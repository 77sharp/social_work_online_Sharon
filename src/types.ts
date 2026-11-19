/**
 * Knowledge layer type definitions (M1).
 *
 * Field names mirror the YAML frontmatter keys one-to-one (kebab-case included)
 * so that a parsed card can be compared against its raw frontmatter without
 * any lossy transformation. Use `toCamel()` when a TypeScript-friendly view
 * is preferred (e.g. from the M2 conversation layer).
 */

/** The seven top-level taxonomy categories (see docs/taxonomy.md). */
export type Category =
  | '01-meta'
  | '02-human-behavior'
  | '03-casework-models'
  | '04-group'
  | '05-ethics'
  | '06-process'
  | '07-age-communication';

/** Allowed `level` values (KF005). */
export type Level =
  | 'meta-theory'
  | 'perspective'
  | 'practice-model'
  | 'technique'
  | 'process'
  | 'hard-constraint'
  | 'communication-pattern';

/** Inclusive age interval `[min, max]` used by 07-age-communication cards. */
export type Band = [number, number];

/** A theory card: frontmatter metadata only (body is loaded lazily). */
export interface TheoryCard {
  id: string;
  title: string;
  category: Category;
  level: Level;
  originator?: string;
  'core-concepts'?: string[];
  'applicable-when'?: string[];
  'conversation-moves'?: string[];
  'risk-flags'?: string[];
  sources?: string[];
  'theory-links'?: string[];
  band?: Band;
  // 07-age-communication specific fields
  'speech-features'?: string[];
  'how-to-talk'?: string[];
  'they-care-about'?: string[];
  pitfalls?: string[];
}

/** A theory card together with its file location. */
export interface TheoryCardEntry {
  card: TheoryCard;
  /** Absolute path of the source markdown file. */
  filePath: string;
  /** Path relative to the index root, always using POSIX separators. */
  relativePath: string;
}

/** A theory card with its markdown body attached. */
export interface TheoryCardFull extends TheoryCard {
  body: string;
}

/** One `risk-flags` entry that matched an input text. */
export interface RiskFlagMatch {
  /** id of the card that owns the matched risk flag. */
  cardId: string;
  title: string;
  category: Category;
  /** The original `risk-flags` entry text. */
  flag: string;
  /** The keyword that actually matched the input text. */
  keyword: string;
  /** Absolute path of the card file. */
  filePath: string;
  /** Priority hint derived from the category (05-ethics ranks first). */
  priority: number;
}

/** Options for `scanRiskFlags`. */
export interface RiskScanOptions {
  /**
   * Matching strategy. `contains` is the M1 implementation (keyword
   * containment). `semantic` is reserved for the M2 embedding-based matcher
   * and currently falls back to `contains`.
   */
  mode?: 'contains' | 'semantic';
  /** Restrict the scan to these categories. */
  categories?: Category[];
  /** Maximum number of returned matches. */
  limit?: number;
}

/** Category order used for priority arbitration (see docs/indexing.md). */
export const CATEGORY_ORDER: readonly Category[] = [
  '05-ethics',
  '06-process',
  '03-casework-models',
  '07-age-communication',
  '02-human-behavior',
  '01-meta',
  '04-group',
];

/** Mapping from category to the mandatory `id` prefix (KF002). */
export const CATEGORY_PREFIXES: Record<Category, string> = {
  '01-meta': 'et',
  '02-human-behavior': 'hb',
  '03-casework-models': 'cw',
  '04-group': 'grp',
  '05-ethics': 'eth',
  '06-process': 'proc',
  '07-age-communication': 'age',
};

/** The full set of valid categories (KF003). */
export const CATEGORIES: readonly Category[] = [
  '01-meta',
  '02-human-behavior',
  '03-casework-models',
  '04-group',
  '05-ethics',
  '06-process',
  '07-age-communication',
];

/** The full set of valid `level` values (KF005). */
export const LEVELS: readonly Level[] = [
  'meta-theory',
  'perspective',
  'practice-model',
  'technique',
  'process',
  'hard-constraint',
  'communication-pattern',
];

/** Fields that must be present on every card (KF001). */
export const REQUIRED_FIELDS: readonly (keyof TheoryCard)[] = [
  'id',
  'title',
  'category',
  'level',
];

/** Fields that hold a list of strings (a scalar is coerced into a 1-item list). */
export const LIST_FIELDS = [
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
] as const;

/** Type guard for the seven taxonomy categories. */
export function isCategory(value: unknown): value is Category {
  return typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);
}

/** Type guard for the allowed `level` values. */
export function isLevel(value: unknown): value is Level {
  return typeof value === 'string' && (LEVELS as readonly string[]).includes(value);
}

/** Coerce a YAML scalar / array into a string list. */
export function toStringArray(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((item) => String(item));
  return [String(value)];
}

/** Normalize a `band` value into a `[min, max]` tuple, or `undefined`. */
export function toBand(value: unknown): Band | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [min, max] = value;
  if (typeof min !== 'number' || typeof max !== 'number') return undefined;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  return [min, max];
}

/**
 * A camelCase view of a card, convenient for the session layer.
 * Nested array fields keep their contents untouched.
 */
export interface TheoryCardCamel {
  id: string;
  title: string;
  category: Category;
  level: Level;
  originator?: string;
  coreConcepts?: string[];
  applicableWhen?: string[];
  conversationMoves?: string[];
  riskFlags?: string[];
  sources?: string[];
  theoryLinks?: string[];
  band?: Band;
  speechFeatures?: string[];
  howToTalk?: string[];
  theyCareAbout?: string[];
  pitfalls?: string[];
}

const CAMEL_MAP: Record<string, keyof TheoryCardCamel> = {
  'core-concepts': 'coreConcepts',
  'applicable-when': 'applicableWhen',
  'conversation-moves': 'conversationMoves',
  'risk-flags': 'riskFlags',
  'theory-links': 'theoryLinks',
  'speech-features': 'speechFeatures',
  'how-to-talk': 'howToTalk',
  'they-care-about': 'theyCareAbout',
};

/** Convert a card into its camelCase view. */
export function toCamel(card: TheoryCard): TheoryCardCamel {
  const out: Record<string, unknown> = {
    id: card.id,
    title: card.title,
    category: card.category,
    level: card.level,
  };
  if (card.originator !== undefined) out.originator = card.originator;
  if (card.band !== undefined) out.band = card.band;
  for (const [raw, camel] of Object.entries(CAMEL_MAP)) {
    const value = (card as unknown as Record<string, unknown>)[raw];
    if (value !== undefined) out[camel] = value;
  }
  return out as unknown as TheoryCardCamel;
}
