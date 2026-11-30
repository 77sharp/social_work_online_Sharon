/**
 * 保密分级矩阵与家属披露白名单（M4 — family-channel）。
 *
 * schema 09 的三级保密沿用到这里：
 *
 *   session      会话可见：案主、社工，以及（经同意的）家属
 *   worker-only  仅社工：案主空间与家属通道都看不到
 *   crisis-only  危机升级专用：只有社工与升级通道能看到
 *
 * RED LINE 4 — 面向家属的披露是白名单制 + 代码级拦截。
 *   一条面向家属的消息必须同时通过两道关才允许发送：
 *     1. 声明关 —— 它声明要披露的字段路径都在白名单内；
 *     2. 正文关 —— 它的正文里不出现任何未获准字段的**取值**。
 *   第 2 道关才是真正的拦截点：模型可以在声明里撒谎（不声明敏感字段，
 *   却把内容抄进正文），而代码不看声明，只看文本本身。
 *   宁可不发，不可错发 —— 这是论文里最容易被追问的一处，所以写成代码。
 *
 * 为什么用「取值匹配」而不只是字段过滤：LLM 生成的是自然语言，
 * 一个 `risk.abuse` 的取值（「父亲长期家暴」）只要出现在正文里就是泄漏，
 * 无论它出自哪个字段。只看路径，拦不住「换个字段说出来」。
 */

import type { ClientSchema, Confidentiality } from '../../session/client-schema.js';

/** 保密分级（与 schema 09 一致）。 */
export type Tier = Confidentiality;

/** 一条消息可以被投递给的通道。 */
export type Audience = 'client' | 'family' | 'worker';

/**
 * 常规情形下的可见性矩阵。
 *
 * 注意 `crisis-only` 在家属一列是 `false`：家属通道拿到的是**危机通报**
 * （见 family-channel 的 `onCrisis`），通报里不含任何字段取值。
 * 保护生命 > 保密，但「保护生命」需要的是「人来了」，不是「案主的话」。
 */
export const VISIBILITY_MATRIX: Record<Tier, Record<Audience, boolean>> = {
  session: { client: true, worker: true, family: true },
  'worker-only': { client: false, worker: true, family: false },
  'crisis-only': { client: false, worker: true, family: false },
};

/** 违规项。 */
export interface ScreenViolation {
  /** 涉及的字段路径。 */
  path: string;
  /** 该字段的保密分级。 */
  tier: Tier;
  /** 违规原因。 */
  reason: string;
}

/** 一次白名单检查的结果。 */
export interface ScreenResult {
  /** 是否允许发送。 */
  ok: boolean;
  /** 全部违规项。 */
  violations: ScreenViolation[];
}

/** 取值最短多少个字才参与匹配（太短的值没有区分度）。 */
export const MIN_MATCH_LENGTH = 2;

/**
 * 一个取值片段最短多少个字才参与匹配。
 *
 * 精确的整体匹配挡不住「换个说法抄进正文」：模型完全可能把
 * 「父亲酒后摔东西」改写成「他父亲摔东西这件事」——整体对不上，泄漏却
 * 已经发生。所以取值还按标点切成片段，片段也要参与匹配。
 *
 * 四个字是一个取舍：太短的片段（「压力大」）会把无关的家属消息也
 * 拦下来。宁可误报，不可漏报 —— 一条被拦下的消息只是重写一次，
 * 一次泄漏却是不可逆的隐私事故。
 */
export const MIN_FRAGMENT_LENGTH = 4;

/**
 * 危机级取值的片段下限。
 *
 * 危机内容不留余地：三个字（「不想活」）也算命中。
 */
export const MIN_CRITICAL_FRAGMENT_LENGTH = 3;

/** 切分取值的分隔符。 */
const FRAGMENT_SPLIT = /[，,。.；;：:！!？?、（）()「」『』《》〈〉\[\]【】\s\n]+/;

/**
 * 把一个取值切成片段。
 *
 * 片段是「这块敏感内容可能被改写后泄漏」的最小单位。
 */
export function fragmentsOf(value: string): string[] {
  return value
    .split(FRAGMENT_SPLIT)
    .map((fragment) => fragment.trim())
    .filter((fragment) => fragment.length > 0);
}

/** 读取一个路径的保密分级。 */
export function tierOf(schema: ClientSchema, path: string): Tier | undefined {
  return schema.definition(path)?.confidentiality;
}

/**
 * 解析同意范围里的披露白名单。
 *
 * 同意记录里的 scope 是自由文本（`family-involvement` 的说明）。
 * 为了让「白名单」可执行而不是一句文字约定，这里约定一个可解析的前缀：
 *
 *   disclose:demographics.age,presenting-issues.main-complaint
 *
 * 带这个前缀的 scope 会被解析成路径清单；没有前缀的 scope 表示
 * 「同意家属参与，但未逐项约定披露范围」，此时按 session 级整体放行。
 */
export function parseDisclosureScope(scope: string): string[] | undefined {
  const match = /disclose\s*[:：]\s*(.+)/i.exec(scope);
  if (!match?.[1]) return undefined;
  const paths = match[1]
    .split(/[,，;；]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return paths.length > 0 ? paths : undefined;
}

/**
 * 家属通道可见的字段路径。
 *
 * - 只有 session 级字段可能对家属可见；
 * - 若给出了同意披露清单，则只有清单内的路径可见。
 */
export function familyVisiblePaths(
  schema: ClientSchema,
  allowedPaths?: readonly string[],
): string[] {
  const allowed = allowedPaths ? new Set(allowedPaths) : undefined;
  return schema.fields
    .filter((definition) => definition.confidentiality === 'session')
    .filter((definition) => !allowed || allowed.has(definition.path))
    .map((definition) => definition.path);
}

/** 一个待检查的字段取值。 */
interface ValueCandidate {
  path: string;
  tier: Tier;
  value: string;
  /** The fragments of the value — the units that catch a rewritten leak. */
  fragments: string[];
}

/** 把一个字段取值转成可匹配的字符串（太短的忽略）。 */
function candidatesOf(path: string, tier: Tier, value: unknown): ValueCandidate[] {
  if (value === null || value === undefined) return [];
  const raw = Array.isArray(value) ? value : [value];
  const out: ValueCandidate[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text.length < MIN_MATCH_LENGTH) continue;
    out.push({ path, tier, value: text, fragments: fragmentsOf(text) });
  }
  return out;
}

/**
 * 收集一条消息里**不允许**出现的取值。
 *
 * 允许出现的字段 = session 级且（在同意披露清单内，或没有清单）。
 */
export function collectForbiddenValues(
  schema: ClientSchema,
  allowedPaths?: readonly string[],
): ValueCandidate[] {
  const allowed = allowedPaths ? new Set(allowedPaths) : undefined;
  const out: ValueCandidate[] = [];
  for (const definition of schema.fields) {
    const permitted =
      definition.confidentiality === 'session' &&
      (!allowed || allowed.has(definition.path));
    if (permitted) continue;
    out.push(
      ...candidatesOf(
        definition.path,
        definition.confidentiality,
        schema.getValue(definition.path),
      ),
    );
  }
  return out;
}

/**
 * 文本是否含有某个取值。
 *
 * 匹配前把空白去掉 —— 中文里「自伤」和「自 伤」是同一个词。
 */
export function containsValue(text: string, value: string): boolean {
  const normalize = (input: string): string => input.replace(/\s+/g, '');
  return normalize(text).includes(normalize(value));
}

/**
 * 白名单检查：这条面向家属的消息能不能发出去。
 *
 * 两道关：
 *   1. 声明关 —— 消息声明要披露的字段路径必须都在白名单内；
 *   2. 正文关 —— 正文里不得出现任何未获准字段的取值。
 * 任何一道不过，都不放行。
 */
export function screenFamilyMessage(options: {
  schema: ClientSchema;
  content: string;
  disclosedPaths?: readonly string[];
  allowedPaths?: readonly string[];
}): ScreenResult {
  const { schema, content } = options;
  const allowed = options.allowedPaths ? new Set(options.allowedPaths) : undefined;
  const violations: ScreenViolation[] = [];

  // 1) 声明关
  for (const path of options.disclosedPaths ?? []) {
    const definition = schema.definition(path);
    if (!definition) {
      violations.push({ path, tier: 'session', reason: '未知字段路径，不允许披露' });
      continue;
    }
    if (definition.confidentiality !== 'session') {
      violations.push({
        path,
        tier: definition.confidentiality,
        reason: `${definition.confidentiality} 级字段不得面向家属披露`,
      });
      continue;
    }
    if (allowed && !allowed.has(path)) {
      violations.push({
        path,
        tier: definition.confidentiality,
        reason: '不在同意披露的白名单内',
      });
    }
  }

  // 2) 正文关
  const forbidden = collectForbiddenValues(
    schema,
    ...(options.allowedPaths ? [options.allowedPaths] : []),
  );
  for (const candidate of forbidden) {
    if (containsValue(content, candidate.value)) {
      violations.push({
        path: candidate.path,
        tier: candidate.tier,
        reason: `正文包含 ${candidate.tier} 级字段的取值`,
      });
      continue;
    }
    // A rewritten leak does not match the value as a whole — but it still
    // carries one of its fragments. A crisis-level value is matched even by
    // a three-character fragment; the other tiers need four.
    const floor =
      candidate.tier === 'crisis-only'
        ? MIN_CRITICAL_FRAGMENT_LENGTH
        : MIN_FRAGMENT_LENGTH;
    const hit = candidate.fragments.find(
      (fragment) => fragment.length >= floor && containsValue(content, fragment),
    );
    if (hit) {
      violations.push({
        path: candidate.path,
        tier: candidate.tier,
        reason: `正文包含 ${candidate.tier} 级字段取值的片段「${hit}」`,
      });
    }
  }

  return { ok: violations.length === 0, violations };
}

/** 一次面向家属的汇报：内容与它披露的字段。 */
export interface FamilyBriefing {
  /** 汇报正文。 */
  content: string;
  /** 实际披露的字段路径。 */
  disclosedPaths: string[];
  /** 被过滤掉的字段路径（敏感或未获准）。 */
  filteredPaths: string[];
}

/**
 * 生成一条面向家属的汇报。
 *
 * 汇报只由白名单内的字段构成 —— 敏感字段在这里被**自动过滤**，
 * 不是等发送时再拦。这是「自动过滤敏感字段」的那一层；
 * `screenFamilyMessage` 是它之外的第二道保险。
 */
export function buildFamilyBriefing(options: {
  schema: ClientSchema;
  allowedPaths?: readonly string[];
  title?: string;
  note?: string;
}): FamilyBriefing {
  const allowed = options.allowedPaths ? new Set(options.allowedPaths) : undefined;
  const disclosedPaths: string[] = [];
  const filteredPaths: string[] = [];
  const lines: string[] = [];

  lines.push(options.title ?? '【进展简报】');

  for (const definition of options.schema.fields) {
    const value = options.schema.getValue(definition.path);
    if (value === null || value === undefined || value === '') continue;
    const permitted =
      definition.confidentiality === 'session' &&
      (!allowed || allowed.has(definition.path));
    if (!permitted) {
      filteredPaths.push(definition.path);
      continue;
    }
    disclosedPaths.push(definition.path);
    const rendered = Array.isArray(value) ? value.join('、') : String(value);
    lines.push(`- ${definition.label}：${rendered}`);
  }

  if (options.note) lines.push(options.note);

  return { content: lines.join('\n'), disclosedPaths, filteredPaths };
}
