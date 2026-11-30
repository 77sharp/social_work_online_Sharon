/**
 * Knowledge index builder (M1).
 *
 * Scans every markdown file below `knowledge/`, parses the YAML frontmatter of
 * each card and
 * keeps only metadata + file path in memory. Card bodies are loaded lazily
 * (see `getByIdWithBody` / `getBody`) to keep the resident index small, as
 * required by docs/indexing.md.
 *
 * This module is pure local parsing: no network, no LLM, no database.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import {
  CATEGORY_ORDER,
  type Band,
  type Category,
  type RiskFlagMatch,
  type RiskScanOptions,
  type TheoryCard,
  type TheoryCardEntry,
  type TheoryCardFull,
  isCategory,
  isLevel,
  toBand,
  toStringArray,
} from './types.js';

/* ------------------------------------------------------------------ */
/* Frontmatter parsing                                                */
/* ------------------------------------------------------------------ */

/** Result of splitting a markdown file into frontmatter + body. */
export interface ParsedDocument {
  /** Parsed frontmatter object (empty when parsing failed). */
  frontmatter: Record<string, unknown>;
  /** Markdown body after the closing `---` delimiter. */
  body: string;
  /** 1-based line number of the opening `---` (0 when absent). */
  frontmatterStartLine: number;
  /** 1-based line number of the closing `---` (0 when absent). */
  frontmatterEndLine: number;
  /** 1-based line number of each top-level frontmatter key. */
  keyLines: Map<string, number>;
  /** Error message when the frontmatter is missing or unparsable. */
  error?: string;
}

const FRONTMATTER_DELIMITER = '---';

/**
 * Split a markdown document into frontmatter and body.
 * Tolerates CRLF line endings so that lint can still report content issues
 * of a CRLF file instead of failing with a parse error.
 */
export function splitFrontmatter(raw: string): ParsedDocument {
  const lines = raw.split(/\r?\n/);
  const keyLines = new Map<string, number>();

  if (lines[0]?.trim() !== FRONTMATTER_DELIMITER) {
    return {
      frontmatter: {},
      body: raw,
      frontmatterStartLine: 0,
      frontmatterEndLine: 0,
      keyLines,
      error: '缺少 frontmatter（文件未以 `---` 开头）',
    };
  }

  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === FRONTMATTER_DELIMITER) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return {
      frontmatter: {},
      body: raw,
      frontmatterStartLine: 0,
      frontmatterEndLine: 0,
      keyLines,
      error: 'frontmatter 未闭合（缺少结束的 `---`）',
    };
  }

  const yamlText = lines.slice(1, end).join('\n');
  let frontmatter: Record<string, unknown> = {};
  let error: string | undefined;
  try {
    const parsed: unknown = parseYaml(yamlText);
    if (parsed === null || parsed === undefined) {
      frontmatter = {};
    } else if (typeof parsed === 'object' && !Array.isArray(parsed)) {
      frontmatter = parsed as Record<string, unknown>;
    } else {
      error = 'frontmatter 不是键值映射';
    }
  } catch (err) {
    error = `frontmatter YAML 解析失败：${(err as Error).message}`;
  }

  for (let i = 1; i < end; i += 1) {
    const match = /^([A-Za-z0-9_][A-Za-z0-9_-]*)\s*:/.exec(lines[i] ?? '');
    if (match?.[1] && !keyLines.has(match[1])) {
      keyLines.set(match[1], i + 1);
    }
  }

  return {
    frontmatter,
    body: lines.slice(end + 1).join('\n'),
    frontmatterStartLine: 1,
    frontmatterEndLine: end + 1,
    keyLines,
    ...(error ? { error } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Card normalisation                                                 */
/* ------------------------------------------------------------------ */

/** Convert a raw frontmatter object into a typed `TheoryCard`. */
export function toTheoryCard(raw: Record<string, unknown>): TheoryCard {
  const card: Record<string, unknown> = {
    id: typeof raw.id === 'string' ? raw.id : String(raw.id ?? ''),
    title: typeof raw.title === 'string' ? raw.title : String(raw.title ?? ''),
    category: raw.category as Category,
    level: raw.level as never,
  };

  if (raw.originator !== undefined) {
    card.originator = String(raw.originator);
  }
  for (const field of [
    'core-concepts',
    'applicable-when',
    'conversation-moves',
    'risk-flags',
    'sources',
    'theory-links',
    'speech-features',
    'how-to-talk',
    'they-care-about',
    'pitfalls',
  ] as const) {
    if (raw[field] !== undefined) {
      card[field] = toStringArray(raw[field]);
    }
  }
  const band = toBand(raw.band);
  if (band) {
    card.band = band;
  }
  return card as unknown as TheoryCard;
}

/* ------------------------------------------------------------------ */
/* Directory scanning                                                 */
/* ------------------------------------------------------------------ */

/** Recursively list all markdown files below `dir`, sorted for determinism. */
export function listMarkdownFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    for (const entry of entries.sort()) {
      if (entry.startsWith('.')) continue;
      const full = join(current, entry);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        walk(full);
      } else if (entry.toLowerCase().endsWith('.md')) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * Resolve the knowledge directory.
 * Prefers `<cwd>/knowledge`, falls back to `<repoRoot>/knowledge` so the CLI
 * and the tests work regardless of the current working directory.
 */
export function resolveKnowledgeDir(dir = 'knowledge'): string {
  const fromCwd = resolve(process.cwd(), dir);
  try {
    if (statSync(fromCwd).isDirectory()) return fromCwd;
  } catch {
    // fall through
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  return resolve(repoRoot, dir);
}

/* ------------------------------------------------------------------ */
/* Risk flag matching                                                  */
/* ------------------------------------------------------------------ */

/**
 * Generic domain words that must never trigger a risk match on their own.
 * They carry no discriminative signal and would produce false positives.
 */
const GENERIC_TERMS = new Set<string>([
  '案主', '案主们', '社工', '社工们', '服务', '服务对象', '工作', '专业', '专业性',
  '对话', '沟通', '交流', '会谈', '谈话', '语言', '方式', '方法', '手段', '策略',
  '风险', '危险', '红线', '底线', '伦理', '道德', '干预', '介入', '过程', '阶段',
  '模式', '模型', '手法', '技巧', '评估', '预估', '计划', '执行', '安排', '情况',
  '注意', '关注', '避免', '防止', '建议', '要求', '必须', '应当', '应该', '需要',
  '可以', '不能', '不得', '不要', '禁止', '严禁', '务必', '任何', '所有', '每个',
  '适用', '不适用', '不适用于', '适用于', '适用对象', '以及', '并且', '或者',
  '问题', '内容', '方面', '部分', '相关', '其他', '必要', '基本', '一般', '通常',
  '可能', '进行', '开展', '提供', '给予', '使用', '采用', '直接', '间接', '明确',
  '具体', '及时', '立即', '优先', '强制', '关键', '核心', '重要', '主要', '当前',
  '未来', '之后', '之前', '同时', '视为', '发现', '检出', '遇到', '出现', '识别',
  '判为', '切换', '发现', '重要', '注意', '工作', '聊天', '话题', '最近', '天气',
  '今天', '不错', '我们', '你们', '他们', '这个', '那个', '一些', '什么', '怎么',
  // Overly generic words that would otherwise match almost any sentence.
  '关系', '信息', '数据', '系统', '网络', '家庭', '支持', '机构', '层面', '方法',
  '过程', '状态', '结果', '情况', '内容', '方面', '问题', '方式', '行为', '故事',
  '角色', '体验', '时间', '事情', '服务', '专业', '团队', '项目', '目标', '计划',
  '指标', '标准', '伦理', '隐私', '认知', '情绪', '情感', '社交', '年龄', '性别',
  '学历', '程度', '兴趣', '需求', '期望', '疑虑', '沟通', '互动', '连接', '接入',
  '触发', '产生', '带来', '提升', '改善', '降低', '增强', '推动', '发生', '形成',
  '存在', '包括', '涉及', '关于', '对于', '至于', '如何', '怎样', '什么样',
]);

/**
 * Characters that must not start or end a keyword.
 * They are grammatical filler and produce noisy n-grams such as `的关`.
 */
const STOP_CHARS = new Set<string>([
  '的', '了', '是', '在', '和', '与', '或', '不', '有', '无', '就', '都', '也',
  '要', '被', '把', '对', '从', '到', '上', '下', '中', '个', '这', '那', '其',
  '该', '以', '为', '而', '但', '并', '且', '更', '最', '很', '太', '所', '如',
  '若', '则', '之', '者', '等', '于', '再', '已', '经', '可', '能', '让', '使',
  '由', '向', '什', '么', '哪', '谁', '怎', '样', '一', '每', '任', '所', '其',
]);

/** Chinese function words / instruction verbs used to split a risk flag. */
const FUNCTION_WORDS: readonly string[] = [
  '不适用于', '适用于', '不得自行', '不得', '不能', '不要', '禁止', '严禁',
  '必须', '应当', '应该', '需要', '可以', '避免', '防止', '注意', '关注',
  '优先', '强制', '任何', '所有', '如果', '因为', '所以', '以及', '并且',
  '或者', '视为', '发现', '检出', '遇到', '出现', '识别', '判为', '切换',
  '不是', '而是', '之后', '之前', '同时', '直接', '立即', '及时', '明确',
  '具体', '务必', '仅当', '只有', '一旦', '存在', '处于', '此时', '此时',
];

/** Characters used to split a risk flag into candidate segments. */
const SEGMENT_SPLIT = /[=＝/／、，,;；。:：|｜()（）\[\]【】「」『』“”"'‘’…—–\n\t]+/;

const CJK = /[一-鿿]/;
const ASCII_WORD = /^[A-Za-z0-9][A-Za-z0-9.'\-]*$/;

/**
 * Extract candidate keywords from one `risk-flags` entry.
 *
 * M1 uses a deliberately simple, deterministic strategy (no NLP model):
 *  1. split the entry on punctuation, whitespace and function words;
 *  2. split mixed CJK/ASCII tokens at their boundary;
 *  3. keep CJK segments of >= 2 characters and ASCII words of >= 3 characters;
 *  4. additionally emit 2- and 3-character n-grams of CJK segments so that a
 *     short input ("我想自杀") still matches a longer flag
 *     ("检出自杀意念/计划 = 强制升级人类社工");
 *  5. drop generic domain words and grammatical filler.
 */
export function extractRiskKeywords(flag: string): string[] {
  const segments = flag
    .split(SEGMENT_SPLIT)
    .flatMap((segment) => segment.split(/\s+/))
    .flatMap((segment) => splitOnFunctionWords(segment))
    .map((segment) => segment.trim())
    .filter(Boolean);

  const keywords = new Set<string>();
  for (const segment of segments) {
    for (const part of splitCjkAscii(segment)) {
      if (ASCII_WORD.test(part)) {
        if (part.length >= 3) keywords.add(part);
        continue;
      }
      const chars = [...part].filter((char) => CJK.test(char));
      if (chars.length < 2) continue;
      keywords.add(chars.join(''));
      for (let size = 2; size <= 3; size += 1) {
        for (let i = 0; i + size <= chars.length; i += 1) {
          const gram = chars.slice(i, i + size).join('');
          keywords.add(gram);
        }
      }
    }
  }

  return [...keywords].filter(isMeaningfulKeyword);
}

/** Split a token into maximal CJK / non-CJK runs. */
function splitCjkAscii(token: string): string[] {
  const runs: string[] = [];
  let current = '';
  let currentIsCjk: boolean | null = null;
  for (const char of token) {
    const isCjk = CJK.test(char);
    if (currentIsCjk !== null && isCjk !== currentIsCjk) {
      runs.push(current);
      current = '';
    }
    currentIsCjk = isCjk;
    current += char;
  }
  if (current) runs.push(current);
  return runs.filter(Boolean);
}

/** Reject keywords that are too generic or built on grammatical filler. */
function isMeaningfulKeyword(keyword: string): boolean {
  if (!keyword || /\s/.test(keyword)) return false;
  if (GENERIC_TERMS.has(keyword)) return false;
  if (ASCII_WORD.test(keyword)) return keyword.length >= 3;
  const chars = [...keyword];
  if (!chars.every((char) => CJK.test(char))) return false;
  if (chars.length < 2) return false;
  const first = chars[0] as string;
  const last = chars[chars.length - 1] as string;
  if (STOP_CHARS.has(first) || STOP_CHARS.has(last)) return false;
  return true;
}

/** Split a segment on Chinese function words, keeping both sides. */
function splitOnFunctionWords(segment: string): string[] {
  const parts: string[] = [];
  let rest = segment;
  let guard = 0;
  while (guard < 50) {
    guard += 1;
    let bestIndex = -1;
    let bestWord = '';
    for (const word of FUNCTION_WORDS) {
      const index = rest.indexOf(word);
      if (index >= 0 && (bestIndex === -1 || index < bestIndex)) {
        bestIndex = index;
        bestWord = word;
      }
    }
    if (bestIndex === -1) {
      parts.push(rest);
      break;
    }
    if (bestIndex > 0) parts.push(rest.slice(0, bestIndex));
    rest = rest.slice(bestIndex + bestWord.length);
  }
  return parts;
}

/** Normalize text for containment matching (case- and whitespace-insensitive). */
function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '');
}

/* ------------------------------------------------------------------ */
/* The index                                                          */
/* ------------------------------------------------------------------ */

/**
 * In-memory index over the knowledge base.
 * Metadata only — card bodies are fetched lazily and cached on demand.
 */
export class KnowledgeIndex {
  readonly root: string;

  private readonly entries = new Map<string, TheoryCardEntry>();
  private readonly categoryIndex = new Map<Category, string[]>();
  private readonly bodyCache = new Map<string, string>();

  constructor(root: string, entries: TheoryCardEntry[]) {
    this.root = root;
    for (const entry of entries) {
      this.entries.set(entry.card.id, entry);
      const ids = this.categoryIndex.get(entry.card.category) ?? [];
      ids.push(entry.card.id);
      this.categoryIndex.set(entry.card.category, ids);
    }
  }

  /** Number of indexed cards. */
  get size(): number {
    return this.entries.size;
  }

  /** All entries, ordered by id. */
  all(): TheoryCardEntry[] {
    return [...this.entries.values()].sort((a, b) => a.card.id.localeCompare(b.card.id));
  }

  /** Metadata of a card (no body). */
  getById(id: string): TheoryCard | undefined {
    return this.entries.get(id)?.card;
  }

  /** Entry (metadata + file path) of a card. */
  getEntry(id: string): TheoryCardEntry | undefined {
    return this.entries.get(id);
  }

  /** Markdown body of a card, loaded and cached on first access. */
  getBody(id: string): string | undefined {
    const cached = this.bodyCache.get(id);
    if (cached !== undefined) return cached;
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const raw = readFileSync(entry.filePath, 'utf-8');
    const body = splitFrontmatter(raw).body;
    this.bodyCache.set(id, body);
    return body;
  }

  /** Metadata plus body of a card. */
  getByIdWithBody(id: string): TheoryCardFull | undefined {
    const card = this.getById(id);
    const body = this.getBody(id);
    if (!card || body === undefined) return undefined;
    return { ...card, body };
  }

  /** All cards of one category, ordered by id. */
  getByCategory(category: Category): TheoryCard[] {
    const ids = this.categoryIndex.get(category) ?? [];
    return ids
      .map((id) => this.entries.get(id)?.card)
      .filter((card): card is TheoryCard => card !== undefined)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * Cards whose `band` covers the given age.
   *
   * Band semantics: **closed** interval `[min, max]` — an age equal to `min`
   * or `max` is covered. This mirrors the natural-language ranges used in the
   * card titles (e.g. "约6-12岁", "约13-18岁"). Two bands that only share an
   * endpoint therefore do not count as overlapping (see lint rule KF004).
   */
  matchByBand(age: number): TheoryCard[] {
    return this.all()
      .map((entry) => entry.card)
      .filter((card) => {
        const band = card.band;
        if (!band) return false;
        return age >= band[0] && age <= band[1];
      })
      .sort((a, b) => (a.band?.[0] ?? 0) - (b.band?.[0] ?? 0) || a.id.localeCompare(b.id));
  }

  /**
   * Scan the whole library for `risk-flags` entries matching the given text.
   *
   * M1 implements keyword containment (see `extractRiskKeywords`). The
   * signature already accepts the future semantic matcher through
   * `options.mode`.
   */
  scanRiskFlags(text: string | string[], options: RiskScanOptions = {}): RiskFlagMatch[] {
    const mode = options.mode ?? 'contains';
    if (mode === 'semantic') {
      // Semantic matching is an M2 feature; fall back to containment for now.
    }
    const inputs = (Array.isArray(text) ? text : [text])
      .filter((item) => typeof item === 'string' && item.trim().length > 0)
      .map(normalize);
    if (inputs.length === 0) return [];

    const allowed = options.categories ? new Set(options.categories) : undefined;
    const matches: RiskFlagMatch[] = [];

    for (const entry of this.all()) {
      const card = entry.card;
      if (allowed && !allowed.has(card.category)) continue;
      const flags = card['risk-flags'] ?? [];
      for (const flag of flags) {
        const keywords = extractRiskKeywords(flag);
        // Prefer the most specific (longest) keyword that matched.
        const ordered = [...keywords].sort((a, b) => b.length - a.length);
        for (const keyword of ordered) {
          const normalizedKeyword = normalize(keyword);
          if (!normalizedKeyword) continue;
          if (inputs.some((input) => input.includes(normalizedKeyword))) {
            matches.push({
              cardId: card.id,
              title: card.title,
              category: card.category,
              flag,
              keyword,
              filePath: entry.filePath,
              priority: CATEGORY_ORDER.indexOf(card.category),
            });
            break;
          }
        }
      }
    }

    matches.sort((a, b) => a.priority - b.priority || a.cardId.localeCompare(b.cardId));
    return typeof options.limit === 'number' ? matches.slice(0, options.limit) : matches;
  }
}

/**
 * Build the knowledge index by scanning `dir` for markdown cards.
 * Cards with an unparsable frontmatter are skipped (lint reports them).
 */
export function buildIndex(dir = 'knowledge'): KnowledgeIndex {
  const root = resolveKnowledgeDir(dir);
  const entries: TheoryCardEntry[] = [];

  for (const filePath of listMarkdownFiles(root)) {
    const raw = readFileSync(filePath, 'utf-8');
    const parsed = splitFrontmatter(raw);
    if (parsed.error) continue;
    const card = toTheoryCard(parsed.frontmatter);
    if (!card.id) continue;
    entries.push({
      card,
      filePath,
      relativePath: relative(root, filePath).split(sep).join('/'),
    });
  }

  return new KnowledgeIndex(root, entries);
}

/** Convenience accessor for the band of a card. */
export function bandOf(card: TheoryCard | undefined): Band | undefined {
  return card?.band;
}

/** Convenience accessor for the `risk-flags` of a card. */
export function riskFlagsOf(card: TheoryCard | undefined): string[] {
  return card?.['risk-flags'] ?? [];
}

export { isCategory, isLevel };
