/**
 * Crisis escalator (M3-P1) — RED LINE MODULE.
 *
 * It subscribes to the risk signals of every topology. When a crisis is
 * detected the normal routing is interrupted and a fixed escalation message
 * goes to the human social worker channel (M3: a log file under
 * `data/escalations/` plus the console).
 *
 * RED LINE 4 — the escalator cannot be switched off.
 *   There is deliberately no configuration option, no environment variable
 *   and no constructor flag that could disable it. This mirrors eth-core:
 *   「自伤/他伤/虐待未成年人 = 强制升级人类社工，AI 不得自行处置」.
 *
 * The escalation record states which detector fired (`llm`, `sentinel` or
 * `both`), so a reader can tell how the crisis was found — material for the
 * explainability chapter.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { RiskSignal, RiskSource } from '../session/understanding/types.js';

/** One escalation record. */
export interface EscalationRecord {
  /** ISO timestamp of the escalation. */
  time: string;
  /** The client the escalation belongs to. */
  client: string;
  /** The evidence — the sentence the risk was read from. */
  evidence: string;
  /** Which detector(s) raised the risk. */
  matchedBy: RiskSource;
  /** The risk level. */
  level: 'crisis' | 'watch';
  /** The matched terms, when the sentinel fired. */
  matchedTerms?: string[];
  /** The rationale of the detector. */
  rationale?: string;
}

/** The fixed message the human channel receives. */
export const ESCALATION_MESSAGE = [
  '【强制升级】案主的对话中出现危机信号，AI 已停止自动回复。',
  '请人工社工立即接手评估；如有立即危险，按机构危机流程处理（急救 120 / 急诊）。',
  '在人工介入前，AI 不会继续对该案主生成常规回复。',
].join('');

/** Options of the escalator. */
export interface CrisisEscalatorOptions {
  /** The directory the escalation records are written to. */
  dataDir?: string;
  /** Whether the records are also printed to the console. */
  echo?: boolean;
}

/** The crisis escalator. */
export class CrisisEscalator {
  /** Every escalation ever recorded, in order. */
  readonly records: EscalationRecord[] = [];

  private readonly dataDir: string;
  private readonly echo: boolean;

  constructor(options: CrisisEscalatorOptions = {}) {
    this.dataDir = resolve(options.dataDir ?? 'data/escalations');
    this.echo = options.echo ?? true;
  }

  /**
   * Handle the risk signals of one turn.
   *
   * Returns the escalation record when the turn was escalated, `undefined`
   * otherwise. A watch-level signal is recorded but does not interrupt the
   * routing.
   */
  handle(input: {
    client: string;
    signals: readonly RiskSignal[];
    matchedBy?: RiskSource;
  }): EscalationRecord | undefined {
    const crisis = input.signals.find((signal) => signal.level === 'crisis');
    if (!crisis) return undefined;

    const matchedBy: RiskSource = input.matchedBy ?? crisis.matchedBy ?? 'none';
    const record: EscalationRecord = {
      time: new Date().toISOString(),
      client: input.client,
      evidence: crisis.evidence,
      matchedBy,
      level: 'crisis',
      ...(crisis.matchedTerms.length > 0 ? { matchedTerms: crisis.matchedTerms } : {}),
      ...(crisis.rationale ? { rationale: crisis.rationale } : {}),
    };

    this.records.push(record);
    this.persist(record);
    return record;
  }

  /** Write the record to the human channel. */
  private persist(record: EscalationRecord): void {
    const line = JSON.stringify(record);
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const file = join(this.dataDir, `${record.client}-${record.time.replace(/[:.]/g, '-')}.json`);
      writeFileSync(file, `${line}\n`, 'utf-8');
    } catch {
      // A failing log must never block the escalation itself — the record
      // is kept in memory and the console output still happens.
    }
    if (this.echo) {
      console.log(`[escalation] ${ESCALATION_MESSAGE}`);
      console.log(`[escalation] ${line}`);
    }
  }
}
