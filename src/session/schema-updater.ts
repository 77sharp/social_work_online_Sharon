/**
 * Schema updater (M2 → M3-P0).
 *
 * M2 used fifteen regular expressions plus a keyword table to read the
 * client schema out of the dialogue. The field test showed that this cannot
 * be a production understanding path: the phrasings are endless, and a
 * missed risk expression is an ethical failure — 「有时候会觉得活着没什么
 * 意思」 produced zero hits.
 *
 * M3 therefore retires the regular expressions completely (they are deleted,
 * not deprecated) and replaces them with:
 *
 *   LLM structured extraction  (primary path)
 *        +
 *   sentinel keyword fallback  (permanent safety net)
 *        ↓
 *   dual-risk arbitration      (either detector may raise a crisis)
 *
 * The understanding layer lives in `src/session/understanding/`.
 */

import type { ClientSchema, FieldSource, FieldStatus } from './client-schema.js';
import {
  CONFIDENCE_THRESHOLD,
  LlmExtractor,
  arbitrateRisk,
  type DualRiskInput,
  type Extraction,
  type Extractor,
  type RiskSignal,
  type RiskVerdict,
  type Utterance,
} from './understanding/index.js';

export type { RiskSignal } from './understanding/types.js';

/** One turn of the dialogue. */
export interface DialogueTurn {
  role: 'client' | 'worker';
  text: string;
}

/** A proposed write against one schema field. */
export interface SchemaPatch {
  path: string;
  value: unknown;
  status: FieldStatus;
  source: FieldSource;
  confidence: number;
  /** The original sentence(s) the value was extracted from. */
  evidence: string[];
}

/** Result of one turn: patches plus risk signals. */
export interface UpdateResult {
  patches: SchemaPatch[];
  risks: RiskSignal[];
  /** The topic the understanding layer assigned to this turn. */
  topic: string;
  /** The arbitration verdict of the dual insurance. */
  verdict: RiskVerdict;
  /** True when the LLM path could not be used and only the sentinel ran. */
  degraded: boolean;
  /** The audit trail of the understanding layer. */
  events: { type: string; at: string; detail: string }[];
}

/** Options of one update. */
export interface UpdateOptions {
  /**
   * The understanding extractor. Defaults to the LLM extractor, which
   * reports itself unavailable when no endpoint is configured — in that case
   * the layer degrades to the sentinel.
   */
  extractor?: Extractor;
  /** The recent turns, oldest first. The current turn is appended automatically. */
  history?: readonly Utterance[];
  /** A summary of the schema handed to the extractor. */
  schemaSummary?: string;
}

/** Status of a value extracted from the client's own words. */
const EXTRACTED_STATUS: FieldStatus = 'collecting';

/** Status of a value the extractor was not sure about. */
const UNCERTAIN_STATUS: FieldStatus = 'uncertain';

/**
 * Build the summary of the current schema that is handed to the extractor.
 *
 * It lists the field paths and their current values so the model does not
 * extract the same field twice.
 */
export function summarizeSchema(schema: ClientSchema): string {
  return schema
    .fields
    .map((definition) => ({ definition, value: schema.get(definition.path) }))
    .filter((entry) => entry.value && entry.value.value !== null)
    .map(
      (entry) =>
        `${entry.definition.path}: ${Array.isArray(entry.value!.value)
          ? entry.value!.value.join('、')
          : String(entry.value!.value)}`,
    )
    .join('\n');
}

/**
 * Convert the patches of an extraction into schema patches.
 *
 * - `source` is always `client` — the value was read out of the client's own
 *   words, it is never a machine inference;
 * - a confidence below the threshold lands the value in `uncertain`;
 * - a confirmed fact is never overwritten.
 */
export function toSchemaPatches(
  extraction: Extraction,
  schema: ClientSchema,
): SchemaPatch[] {
  const patches: SchemaPatch[] = [];
  for (const patch of extraction.patches) {
    if (!schema.has(patch.path)) continue;
    const existing = schema.get(patch.path);
    if (existing?.status === 'confirmed') continue;
    patches.push({
      path: patch.path,
      value: patch.value,
      status: patch.confidence >= CONFIDENCE_THRESHOLD ? EXTRACTED_STATUS : UNCERTAIN_STATUS,
      source: 'client',
      confidence: patch.confidence,
      evidence: [patch.evidence],
    });
  }
  return patches;
}

/**
 * Produce the schema patches for one dialogue turn.
 *
 * Only client turns carry information; worker turns are ignored.
 */
export async function update(
  turn: DialogueTurn,
  schema: ClientSchema,
  options: UpdateOptions = {},
): Promise<SchemaPatch[]> {
  return (await updateTurn(turn, schema, options)).patches;
}

/**
 * Produce patches, risk signals and the arbitration verdict for one turn.
 *
 * The order is fixed:
 *   1. the LLM extractor reads the dialogue (primary understanding path);
 *   2. the sentinel scans the same text (permanent safety net);
 *   3. the dual insurance arbitrates — either detector may raise a crisis.
 */
export async function updateTurn(
  turn: DialogueTurn,
  schema: ClientSchema,
  options: UpdateOptions = {},
): Promise<UpdateResult> {
  if (turn.role !== 'client') {
    const empty: DualRiskInput = { turns: [], llmRisk: null, degraded: false };
    return {
      patches: [],
      risks: [],
      topic: '',
      verdict: arbitrateRisk(empty),
      degraded: false,
      events: [],
    };
  }

  const text = turn.text ?? '';
  if (text.trim().length === 0) {
    const empty: DualRiskInput = { turns: [], llmRisk: null, degraded: false };
    return {
      patches: [],
      risks: [],
      topic: '',
      verdict: arbitrateRisk(empty),
      degraded: false,
      events: [],
    };
  }

  const extractor = options.extractor ?? new LlmExtractor();
  const history: Utterance[] = [...(options.history ?? []), turn];

  const outcome = await extractor.extract({
    turns: history,
    schemaSummary: options.schemaSummary ?? summarizeSchema(schema),
  });

  const extraction = outcome.extraction;
  const patches = extraction ? toSchemaPatches(extraction, schema) : [];

  // The dual insurance: the LLM judgement and the sentinel are independent.
  const verdict = arbitrateRisk({
    turns: history,
    llmRisk: extraction?.risk ?? null,
    degraded: outcome.degraded,
  });

  // The risk is recorded in the sensitive branch of the schema as well.
  if (verdict.level !== 'none' && schema.has('risk.self-harm')) {
    const existing = schema.get('risk.self-harm');
    if (existing?.status !== 'confirmed') {
      const terms = [...new Set(verdict.signals.flatMap((signal) => signal.matchedTerms))];
      const evidence = verdict.signals.map((signal) => signal.evidence);
      patches.push({
        path: 'risk.self-harm',
        value: terms.length > 0 ? terms.join('、') : verdict.signals[0]?.rationale ?? '本轮命中风险',
        status: EXTRACTED_STATUS,
        source: 'client',
        confidence: 1,
        evidence,
      });
    }
  }

  return {
    patches,
    risks: verdict.signals,
    topic: extraction?.topic ?? '',
    verdict,
    degraded: outcome.degraded,
    events: outcome.events,
  };
}

/** Apply a set of patches to a schema. */
export function applyPatches(schema: ClientSchema, patches: readonly SchemaPatch[]): void {
  for (const patch of patches) {
    schema.set(patch.path, {
      value: patch.value,
      status: patch.status,
      source: patch.source,
      confidence: patch.confidence,
      evidence: patch.evidence,
    });
  }
}
