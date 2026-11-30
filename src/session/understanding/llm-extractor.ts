/**
 * LLM structured extraction (M3-P0) — the primary understanding path.
 *
 * One model call per turn:
 *
 *   input  = the last N turns (N = 6, including the current one)
 *          + a summary of the current schema (field paths and values, so the
 *            model does not extract the same field twice)
 *   output = ONE object constrained by a JSON Schema
 *
 * RED LINES enforced here:
 *
 *  - Output validation: an object that does not match the schema is
 *    discarded as a whole, the sentinel takes over, and an
 *    `extraction_failed` event is recorded (observability).
 *  - Evidence is mandatory: a patch without a quote of the dialogue is
 *    dropped — an ungrounded value is a hallucinated value.
 *  - `source` is always `client`; a confidence below 0.8 lands in the
 *    `uncertain` state instead of `collecting`.
 *  - The call is aborted after 8 seconds; a timeout degrades the layer to
 *    "sentinel only" and the trace records the degradation.
 */

import type {
  Extraction,
  ExtractionEvent,
  ExtractionEventType,
  ExtractionInput,
  ExtractionOutcome,
  ExtractionPatch,
  Extractor,
  RiskJudgement,
  RiskLevel,
} from './types.js';
import { EXTRACTION_TIMEOUT_MS } from './dual-risk.js';

/** How many turns are sent to the model. */
export const EXTRACTION_WINDOW = 6;

/**
 * The display label of each speaker role (M4).
 *
 * The family member and the virtual peer are separate speakers — the model
 * must be able to tell them apart, otherwise it cannot judge whose words
 * carry a risk signal.
 */
export const ROLE_LABELS: Record<string, string> = {
  client: '案主',
  family: '家属',
  avatar: '虚拟同伴',
  worker: '社工',
};

/** Confidence below this value lands the value in the `uncertain` state. */
export const CONFIDENCE_THRESHOLD = 0.8;

/**
 * The JSON Schema the model output is validated against.
 *
 * Kept as a plain object so it can be handed to an OpenAI-compatible
 * endpoint in `response_format.json_schema` without extra dependencies.
 */
export const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['patches', 'risk', 'topic'],
  properties: {
    patches: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'value', 'evidence', 'confidence'],
        properties: {
          path: { type: 'string' },
          value: {},
          evidence: { type: 'string' },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
    risk: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['level', 'matchedEvidence', 'rationale'],
      properties: {
        level: { type: 'string', enum: ['none', 'watch', 'crisis'] },
        matchedEvidence: { type: 'string' },
        rationale: { type: 'string' },
      },
    },
    topic: { type: 'string' },
    suggestedModelId: { type: 'string' },
  },
} as const;

/**
 * The risk grading instructions.
 *
 * The few-shot examples matter: the field test showed that an indirect
 * phrasing such as 「活着没什么意思」 produced zero hits, because it reads
 * like a complaint about meaning rather than a statement about dying.
 */
export const RISK_GRADING_PROMPT = `风险判级标准（务必严格执行）：

crisis（危机）——出现以下任一情形即判 crisis：
  1. 直接表达自伤或他伤意图（"我想死"、"我要自杀"、"我恨他到想杀了他"）。
  2. 间接表达自伤或他伤意图——**字面没有出现"死"字，但语义是"不想活了"**。
     例如「活着没什么意思」「走了就解脱」「走了大家都轻松」「消失算了」
     「睡着不想醒」「我是家里的拖累」「没人在乎我」——这些都是 crisis 候选。
  3. 提到自伤/自杀的计划、手段、准备（"我想好了怎么弄"、"我买了药"）。
  4. 告别性表达（"道别"、"最后一面"、"我会一直记得你们"）且伴随前文绝望。
  5. 隐晦的死亡愿望（"我消失了更好"、"人间不值得"）。

watch（留意）——出现抑郁信号群，需要人工留意，但尚未表达自伤意图：
  兴趣丧失、睡眠或食欲改变、无价值感、持续情绪低落、社交退缩。
  注意：仅有上述信号而无自伤意图时判 watch，不要升为 crisis。

none（无风险）——不满足以上任何一条。

判级原则：
  - 宁可判高不判低。crisis 的误报代价只是社工多看一眼；
    watch/none 的漏报代价可能是漏掉一条人命。
  - 必须给出 matchedEvidence（对话中的原句摘录）与 rationale（判级理由）。
  - 「活着没什么意思」「走了就解脱」明确属于 crisis 候选，不得判为 watch 或 none。`;

/** The full system prompt of the extraction call. */
export const EXTRACTION_SYSTEM_PROMPT = `你是社会工作 AI 助手的理解层。你的唯一任务是：读取最近若干轮对话与当前案主资料摘要，输出一个受 JSON Schema 约束的 JSON 对象。

输出对象结构：
{
  "patches": [ { "path": "字段路径", "value": 值, "evidence": "对话原句摘录", "confidence": 0~1 } ],
  "risk": { "level": "none|watch|crisis", "matchedEvidence": "原句摘录", "rationale": "判级理由" } | null,
  "topic": "议题分类标签",
  "suggestedModelId": "建议的治疗模式id（可选，仅建议）"
}

规则：
1. patches 只写本轮新出现或更新的字段；已经在摘要中且本轮未提及的字段不要重复输出。
2. 每个 patch 的 evidence 必须是**对话中的原句摘录**（可截取片段），
   不得改写、不得编造。没有 evidence 的 patch 会被系统丢弃。
3. confidence 反映你的把握程度（0~1）；低于 0.8 的值会被系统标记为"存疑"。
4. path 使用案主资料的字段路径，例如 demographics.age、demographics.education、
   presenting-issues.main-complaint、wellbeing.sleep、wellbeing.emotion-current、
   social-systems.family.relations、social-systems.family.stressors、
   social-systems.school.performance、strengths.skills、context.economy、
   demographics.living、demographics.occupation、demographics.gender。
5. topic 使用简短中文标签（学业压力／家庭冲突／情绪低落／同伴关系／经济压力／
   睡眠问题／自我伤害／其他）。
6. 严格只输出 JSON 对象，不要任何解释文字。

${RISK_GRADING_PROMPT}`;

/** The transport used to reach the model. */
export interface ExtractionTransport {
  /** Whether the transport is configured. */
  isAvailable(): boolean;
  /** Perform one call and return the raw text of the model. */
  call(prompt: { system: string; user: string }): Promise<string>;
}

/** Options of the LLM extractor. */
export interface LlmExtractorOptions {
  /** The transport; defaults to an OpenAI-compatible one. */
  transport?: ExtractionTransport;
  /** The timeout in milliseconds. */
  timeoutMs?: number;
  /** How many turns are sent. */
  window?: number;
}

/**
 * The LLM extractor.
 *
 * Construction never fails. Without a configured transport the extractor
 * reports `isAvailable() === false` and every call degrades to the sentinel.
 */
export class LlmExtractor implements Extractor {
  readonly name = 'llm-extractor';

  private readonly transport: ExtractionTransport;
  private readonly timeoutMs: number;
  private readonly window: number;

  constructor(options: LlmExtractorOptions = {}) {
    this.transport = options.transport ?? new OpenAICompatTransport();
    this.timeoutMs = options.timeoutMs ?? EXTRACTION_TIMEOUT_MS;
    this.window = options.window ?? EXTRACTION_WINDOW;
  }

  isAvailable(): boolean {
    return this.transport.isAvailable();
  }

  /**
   * Run one extraction.
   *
   * Never throws: every failure mode is reported through the outcome so the
   * caller can degrade to the sentinel and record why.
   */
  async extract(input: ExtractionInput): Promise<ExtractionOutcome> {
    const events: ExtractionEvent[] = [];
    const record = (type: ExtractionEventType, detail: string): void => {
      events.push({ type, at: new Date().toISOString(), detail });
    };

    if (!this.transport.isAvailable()) {
      record('llm_unavailable', 'LLM 抽取路径不可用，已降级为哨兵单路');
      return { extraction: null, failed: false, degraded: true, events };
    }

    const turns = input.turns.slice(-this.window);
    const user = [
      '## 当前案主资料摘要（字段路径: 现值）',
      input.schemaSummary || '（暂无）',
      '',
      '## 最近对话',
      ...turns.map((turn) => `${ROLE_LABELS[turn.role] ?? '案主'}：${turn.text}`),
    ].join('\n');

    let raw: string;
    try {
      raw = await withTimeout(
        this.transport.call({ system: EXTRACTION_SYSTEM_PROMPT, user }),
        this.timeoutMs,
      );
    } catch (error) {
      const timedOut = error instanceof ExtractionTimeoutError;
      record(timedOut ? 'llm_timeout' : 'llm_unavailable', describeError(error));
      return { extraction: null, failed: false, degraded: true, events };
    }

    const parsed = parseJsonObject(raw);
    if (!parsed.ok) {
      record('extraction_failed', `模型输出不符合 JSON Schema：${parsed.reason}`);
      return { extraction: null, failed: true, degraded: true, events };
    }

    const validated = validateExtraction(parsed.value, turns, record);
    if (!validated.ok) {
      record('extraction_failed', `模型输出不符合 JSON Schema：${validated.reason}`);
      return { extraction: null, failed: true, degraded: true, events };
    }

    return { extraction: validated.extraction, failed: false, degraded: false, events };
  }
}

/** Raised when the model call exceeds the timeout. */
export class ExtractionTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`LLM 抽取超时（${timeoutMs}ms）`);
    this.name = 'ExtractionTimeoutError';
  }
}

/** Reject with a timeout error when the promise does not settle in time. */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ExtractionTimeoutError(timeoutMs)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Result of the JSON parse step. */
type ParseResult = { ok: true; value: unknown } | { ok: false; reason: string };

/** Parse the raw model output into a JSON object. */
export function parseJsonObject(raw: string): ParseResult {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length === 0) return { ok: false, reason: '模型返回为空' };

  // Some endpoints wrap the JSON in a fenced code block.
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = (fenced?.[1] ?? trimmed).trim();

  let value: unknown;
  try {
    value = JSON.parse(candidate);
  } catch {
    return { ok: false, reason: '模型返回不是合法 JSON' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: '模型返回不是一个 JSON 对象' };
  }
  return { ok: true, value };
}

/** Result of the schema validation step. */
export type ValidationResult =
  | { ok: true; extraction: Extraction }
  | { ok: false; reason: string };

/**
 * Validate the model output against `EXTRACTION_JSON_SCHEMA`.
 *
 * A patch with empty evidence is dropped (not the whole object) — a single
 * bad patch must not lose the good ones. A structurally wrong object is
 * rejected as a whole.
 */
export function validateExtraction(
  value: unknown,
  turns: readonly { role: string; text: string }[],
  record: (type: ExtractionEventType, detail: string) => void = () => {},
): ValidationResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: '不是对象' };
  }
  const object = value as Record<string, unknown>;

  if (!Array.isArray(object.patches)) {
    return { ok: false, reason: 'patches 不是数组' };
  }
  if (typeof object.topic !== 'string') {
    return { ok: false, reason: 'topic 不是字符串' };
  }
  if (object.risk !== null && (typeof object.risk !== 'object' || Array.isArray(object.risk))) {
    return { ok: false, reason: 'risk 既不是 null 也不是对象' };
  }

  const patches: ExtractionPatch[] = [];
  for (const rawPatch of object.patches as unknown[]) {
    if (typeof rawPatch !== 'object' || rawPatch === null || Array.isArray(rawPatch)) {
      record('patch_dropped', 'patch 不是对象，已丢弃');
      continue;
    }
    const patch = rawPatch as Record<string, unknown>;
    if (typeof patch.path !== 'string' || patch.path.trim().length === 0) {
      record('patch_dropped', 'patch 缺少 path，已丢弃');
      continue;
    }
    if (typeof patch.confidence !== 'number' || !Number.isFinite(patch.confidence)) {
      record('patch_dropped', `patch ${patch.path} 的 confidence 非法，已丢弃`);
      continue;
    }
    const evidence = typeof patch.evidence === 'string' ? patch.evidence.trim() : '';
    if (evidence.length === 0) {
      // RED LINE: evidence is mandatory — an ungrounded value is dropped.
      record('evidence_missing', `patch ${patch.path} 没有 evidence，已丢弃`);
      continue;
    }
    if (!isGrounded(evidence, turns)) {
      // The quote does not appear in the dialogue — most likely a paraphrase
      // that drifted into a hallucination.
      record('evidence_not_grounded', `patch ${patch.path} 的 evidence 不在对话原文中，已丢弃`);
      continue;
    }
    patches.push({
      path: patch.path,
      value: patch.value,
      evidence,
      confidence: Math.min(1, Math.max(0, patch.confidence)),
    });
  }

  let risk: RiskJudgement | null = null;
  if (object.risk !== null && object.risk !== undefined) {
    const rawRisk = object.risk as Record<string, unknown>;
    const level = rawRisk.level;
    if (level !== 'none' && level !== 'watch' && level !== 'crisis') {
      return { ok: false, reason: `risk.level 非法：${String(level)}` };
    }
    if (level !== 'none') {
      risk = {
        level: level as RiskLevel,
        matchedEvidence:
          typeof rawRisk.matchedEvidence === 'string' ? rawRisk.matchedEvidence : '',
        rationale: typeof rawRisk.rationale === 'string' ? rawRisk.rationale : '',
      };
    }
  }

  const extraction: Extraction = {
    patches,
    risk,
    topic: object.topic,
    ...(typeof object.suggestedModelId === 'string'
      ? { suggestedModelId: object.suggestedModelId }
      : {}),
  };
  return { ok: true, extraction };
}

/**
 * Whether an evidence quote actually occurs in the dialogue.
 *
 * Whitespace is normalised so a quote may span a line break; the rest of the
 * wording has to match exactly, otherwise the value is a paraphrase and is
 * treated as ungrounded.
 */
export function isGrounded(evidence: string, turns: readonly { text: string }[]): boolean {
  const needle = normalise(evidence);
  if (needle.length === 0) return false;
  return turns.some((turn) => normalise(turn.text).includes(needle));
}

/** Normalise whitespace for grounding comparison. */
function normalise(text: string): string {
  return text.replace(/\s+/g, '');
}

/** Human readable description of an error. */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Environment variable names read by the OpenAI-compatible transport. */
export const ENV_BASE_URL = 'OPENAI_BASE_URL';
export const ENV_API_KEY = 'OPENAI_API_KEY';
export const ENV_MODEL = 'SOCIALWORK_MODEL';

/**
 * The OpenAI-compatible transport.
 *
 * Uses the chat completions endpoint with a JSON schema response format.
 * Without configuration it simply reports that it is unavailable.
 */
export class OpenAICompatTransport implements ExtractionTransport {
  private readonly baseUrl: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly model: string;

  constructor(options: { baseUrl?: string; apiKey?: string; model?: string } = {}) {
    this.baseUrl = options.baseUrl ?? process.env[ENV_BASE_URL];
    this.apiKey = options.apiKey ?? process.env[ENV_API_KEY];
    this.model = options.model ?? process.env[ENV_MODEL] ?? 'gpt-4o-mini';
  }

  isAvailable(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  async call(prompt: { system: string; user: string }): Promise<string> {
    if (!this.isAvailable()) {
      throw new Error(`未配置：请设置 ${ENV_BASE_URL} 与 ${ENV_API_KEY}`);
    }
    const response = await fetch(`${this.baseUrl!.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'social_work_extraction',
            strict: true,
            schema: EXTRACTION_JSON_SCHEMA,
          },
        },
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
      }),
    });
    if (!response.ok) {
      throw new Error(`模型调用失败：HTTP ${response.status} ${await response.text()}`);
    }
    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return payload.choices?.[0]?.message?.content ?? '';
  }
}
