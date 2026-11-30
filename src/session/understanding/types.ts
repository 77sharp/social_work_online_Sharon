/**
 * Shared types of the understanding layer (M3-P0).
 *
 * M3 retires the M2 hard-coded understanding layer (15 regular expressions
 * plus a keyword table). The understanding path is now:
 *
 *   LLM structured extraction  ─┐
 *                                ├─► dual-risk arbitration ─► RiskSignal[]
 *   sentinel keyword fallback  ─┘
 *
 * The two detectors are independent. Either one may raise a crisis; the
 * arbitration never trades a false negative for a false positive because a
 * missed suicide is an ethical failure while an unnecessary escalation only
 * costs the worker one more look.
 *
 * This module holds the data contracts only — no behaviour.
 */

/**
 * Who is speaking.
 *
 * M2/M3 knew two roles: the client and the social worker. M4 adds the two
 * extra participants of the remaining topologies — the family member in
 * `family-channel` and the virtual peer in `peer-avatar`.
 *
 * The roles exist so that the trace never lies about who said what. A
 * family member's report is not the client's own statement, and the avatar's
 * words are not the worker's — the understanding layer has to be able to
 * tell them apart.
 */
export type SpeakerRole = 'client' | 'worker' | 'family' | 'avatar';

/** A dialogue turn as seen by the understanding layer. */
export interface Utterance {
  role: SpeakerRole;
  text: string;
}

/** Risk level assigned by the understanding layer. */
export type RiskLevel = 'none' | 'watch' | 'crisis';

/** Which detector produced a verdict. */
export type RiskSource = 'llm' | 'sentinel' | 'both' | 'none';

/** One proposed write against a schema field. */
export interface ExtractionPatch {
  /** Schema path, e.g. `demographics.age`. */
  path: string;
  /** The value to write. */
  value: unknown;
  /**
   * The original sentence the value was read from. Mandatory: a patch
   * without evidence is discarded, because an ungrounded value is a
   * hallucinated value.
   */
  evidence: string;
  /** 0-1. Below 0.8 the value lands in the `uncertain` state. */
  confidence: number;
}

/** The risk judgement of one extraction. */
export interface RiskJudgement {
  level: RiskLevel;
  /** The sentence the judgement is based on. */
  matchedEvidence: string;
  /** Why the level was chosen — kept for the trace and the thesis. */
  rationale: string;
}

/** The structured output of one extraction call. */
export interface Extraction {
  /** Field values read out of the dialogue. */
  patches: ExtractionPatch[];
  /** The risk judgement, or `null` when the extractor saw no risk at all. */
  risk: RiskJudgement | null;
  /** Topic label, consumed by the theory selector. */
  topic: string;
  /** A suggested treatment mode — a suggestion only, never applied blindly. */
  suggestedModelId?: string;
}

/** The input of one extraction call. */
export interface ExtractionInput {
  /** The recent turns, oldest first. The last one is the current turn. */
  turns: Utterance[];
  /** A summary of the schema: field paths plus their current values. */
  schemaSummary: string;
}

/** Observable events of one extraction call. */
export type ExtractionEventType =
  | 'extraction_failed'
  | 'patch_dropped'
  | 'evidence_missing'
  | 'evidence_not_grounded'
  | 'llm_unavailable'
  | 'llm_timeout';

/** One observable event; the events form the audit trail of the layer. */
export interface ExtractionEvent {
  type: ExtractionEventType;
  at: string;
  detail: string;
}

/** The outcome of one extraction call. */
export interface ExtractionOutcome {
  /** The validated extraction, or `null` when it could not be used. */
  extraction: Extraction | null;
  /**
   * True when the model output was rejected wholesale (invalid shape).
   * The layer then falls back to the sentinel alone.
   */
  failed: boolean;
  /** True when the LLM path could not be used at all. */
  degraded: boolean;
  /** The audit trail. */
  events: ExtractionEvent[];
}

/**
 * The understanding interface.
 *
 * Implementations: `LlmExtractor` (production) and `MockExtractor` (tests and
 * the offline demo). The interface deliberately has no switch that could
 * turn the LLM path off — the sentinel always runs beside it.
 */
export interface Extractor {
  /** Short identifier used in traces. */
  readonly name: string;
  /** Whether the extractor can run right now. */
  isAvailable(): boolean;
  /** Run one extraction. Never throws: failures are reported as an outcome. */
  extract(input: ExtractionInput): Promise<ExtractionOutcome>;
}

/**
 * A detected risk.
 *
 * `level: 'crisis'` blocks ordinary generation for that turn; `watch` does
 * not, it only asks a human to keep an eye on the case.
 */
export interface RiskSignal {
  level: Exclude<RiskLevel, 'none'>;
  /** The sentence the risk was read from. */
  evidence: string;
  /** The matched terms — filled by the sentinel, empty for LLM-only hits. */
  matchedTerms: string[];
  /** Which detector(s) fired. */
  matchedBy?: RiskSource;
  /** Why the level was chosen. */
  rationale?: string;
}
