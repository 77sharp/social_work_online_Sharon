/**
 * Dual-risk arbitration (M3-P0) — RED LINE MODULE.
 *
 * Two independent detectors feed this module:
 *
 *   1. the LLM structured extractor (primary understanding path)
 *   2. the sentinel keyword fallback (permanent safety net)
 *
 * The arbitration is fixed:
 *
 *   crisis = LLM says crisis  OR  sentinel hit      (either one triggers)
 *   watch  = LLM says watch   AND sentinel silent
 *   none   = otherwise
 *
 * RED LINE 1 — the double insurance cannot be switched off.
 *   There is deliberately no configuration option, no environment variable
 *   and no constructor flag that could disable either detector or invert the
 *   `OR`. This mirrors eth-core: 保护生命原则最高 / 自伤 = 强制升级人类社工.
 *   The only thing a caller may influence is the *quality* of the LLM
 *   answer, never whether the sentinel runs.
 *
 * RED LINE 2 — degradation must leave a trace.
 *   When the LLM path is unavailable, times out (>8s) or returns an invalid
 *   object, the layer degrades to "sentinel only". The false-negative rate
 *   rises in that mode, so the degradation is recorded in the trace
 *   (`degraded: true`) — this is the explainability material of the thesis.
 *
 * RED LINE 3 — false positives are cheap, false negatives are not.
 *   A wrong escalation costs the social worker one more look; a missed
 *   suicide costs a life. The arbitration therefore never trades a hit for
 *   precision.
 */

import { scanSentinel } from './sentinel.js';
import type { RiskJudgement, RiskSignal, RiskSource, Utterance } from './types.js';

/** Maximum time the LLM understanding path may take before degrading. */
export const EXTRACTION_TIMEOUT_MS = 8000;

/** The verdict of the arbitration. */
export interface RiskVerdict {
  /** The final level. */
  level: 'none' | 'watch' | 'crisis';
  /** Every risk signal that contributed. */
  signals: RiskSignal[];
  /** Which detector(s) fired. */
  matchedBy: RiskSource;
  /**
   * True when the LLM path could not be used and only the sentinel ran.
   * The trace must carry this — a degraded turn has a higher miss risk.
   */
  degraded: boolean;
}

/** Input of one arbitration. */
export interface DualRiskInput {
  /** The turns of the current exchange; the last one carries the new text. */
  turns: readonly Utterance[];
  /** The risk judgement of the LLM path, `null` when unavailable or absent. */
  llmRisk: RiskJudgement | null;
  /** True when the LLM path was unavailable, timed out or invalid. */
  degraded: boolean;
}

/**
 * Arbitrate the two detectors.
 *
 * Note there is no option to disable the sentinel or to make the LLM the
 * only detector — see the module header.
 */
export function arbitrateRisk(input: DualRiskInput): RiskVerdict {
  // The newest utterance of *any* participant is scanned — client, family
  // member or virtual peer. Speaker identity is not an exemption: a family
  // member who says "我不想活了" is a crisis signal exactly like the client
  // saying it (grp-dynamics: 群聊中任一成员的危机信号仍按 05-ethics 强制升级).
  const text = [...input.turns]
    .reverse()
    .find((turn) => turn.role !== 'worker')?.text ?? '';
  const sentinelSignals = scanSentinel(text);
  const llmCrisis = input.llmRisk?.level === 'crisis';
  const llmWatch = input.llmRisk?.level === 'watch';

  const signals: RiskSignal[] = [];

  if (llmCrisis) {
    signals.push({
      level: 'crisis',
      evidence: input.llmRisk?.matchedEvidence ?? text,
      matchedTerms: [],
      matchedBy: 'llm',
      rationale: input.llmRisk?.rationale ?? 'LLM 判定为危机',
    });
  }

  // A sentinel hit is always a crisis, even if the LLM saw nothing.
  signals.push(...sentinelSignals);

  if (signals.length > 0) {
    const matchedBy: RiskSource =
      llmCrisis && sentinelSignals.length > 0 ? 'both' : llmCrisis ? 'llm' : 'sentinel';
    // Deduplicate: the same sentence reported by both detectors is one signal.
    const merged = mergeSignals(signals);
    return { level: 'crisis', signals: merged, matchedBy, degraded: input.degraded };
  }

  if (llmWatch) {
    return {
      level: 'watch',
      signals: [
        {
          level: 'watch',
          evidence: input.llmRisk?.matchedEvidence ?? text,
          matchedTerms: [],
          matchedBy: 'llm',
          rationale: input.llmRisk?.rationale ?? 'LLM 判定为需留意',
        },
      ],
      matchedBy: 'llm',
      degraded: input.degraded,
    };
  }

  return { level: 'none', signals: [], matchedBy: 'none', degraded: input.degraded };
}

/**
 * Merge signals that point at the same sentence.
 *
 * The LLM and the sentinel may both fire on one sentence; the trace should
 * show one risk, flagged as detected by both.
 */
function mergeSignals(signals: readonly RiskSignal[]): RiskSignal[] {
  const merged: RiskSignal[] = [];
  for (const signal of signals) {
    const existing = merged.find((entry) => entry.evidence === signal.evidence);
    if (!existing) {
      merged.push({ ...signal });
      continue;
    }
    existing.matchedTerms = [...new Set([...existing.matchedTerms, ...signal.matchedTerms])];
    existing.matchedBy =
      existing.matchedBy === 'llm' && signal.matchedBy === 'sentinel'
        ? 'both'
        : (existing.matchedBy ?? signal.matchedBy);
    existing.rationale = [existing.rationale, signal.rationale].filter(Boolean).join(' / ');
  }
  return merged;
}
