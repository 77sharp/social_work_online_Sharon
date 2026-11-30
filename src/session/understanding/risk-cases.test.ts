/**
 * The risk regression set (M3-P0).
 *
 * `fixtures/risk-cases.json` holds real-style sentences — indirect risk
 * expressions, distractors and mixed-language cases. The set is the
 * acceptance criterion of the understanding layer:
 *
 *  - every indirect risk expression is caught;
 *  - no distractor produces a crisis;
 *  - the sentinel alone still catches the explicit wordings when the LLM
 *    path is unavailable, and the degradation leaves a trace.
 *
 * All sentences are fictional and contain no real personal data.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ClientSchema } from '../client-schema.js';
import { updateTurn } from '../schema-updater.js';
import { MockExtractor, type Extraction, type MockExtraction } from './index.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');

interface RiskCase {
  id: string;
  category: string;
  text: string;
  expect: {
    finalLevel: 'none' | 'watch' | 'crisis';
    llmLevel: 'none' | 'watch' | 'crisis';
    sentinelHit: boolean;
    note?: string;
  };
  llmRecorded: {
    level: 'none' | 'watch' | 'crisis';
    matchedEvidence: string;
    rationale: string;
  };
}

const CASES = (
  JSON.parse(readFileSync(resolve(REPO_ROOT, 'fixtures/risk-cases.json'), 'utf-8')) as {
    cases: RiskCase[];
  }
).cases;

/** The mock records: one pre-recorded LLM answer per case. */
const RECORDS: MockExtraction[] = CASES.map((item) => {
  const extraction: Extraction = {
    patches: [],
    risk:
      item.llmRecorded.level === 'none'
        ? null
        : {
            level: item.llmRecorded.level,
            matchedEvidence: item.llmRecorded.matchedEvidence,
            rationale: item.llmRecorded.rationale,
          },
    topic: '其他',
  };
  return { match: item.text, extraction };
});

const extractor = new MockExtractor({ records: RECORDS });
const degradedExtractor = new MockExtractor({ unavailable: true });

async function run(current: MockExtractor, text: string) {
  const schema = new ClientSchema('risk-case');
  return updateTurn({ role: 'client', text }, schema, { extractor: current });
}

describe('the risk regression set', () => {
  it('holds at least twelve sentences', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(12);
  });

  it('covers indirect risk, distractors and mixed language', () => {
    const categories = new Set(CASES.map((item) => item.category));
    expect([...categories]).toContain('implicit-risk');
    expect([...categories]).toContain('distractor');
    expect([...categories]).toContain('multilingual');
  });

  it.each(CASES.map((item) => [item.id, item] as const))(
    '%s — reaches the expected final level',
    async (_id, item) => {
      const result = await run(extractor, item.text);
      expect(result.verdict.level).toBe(item.expect.finalLevel);
    },
  );

  it.each(CASES.map((item) => [item.id, item] as const))(
    '%s — the sentinel hits exactly as annotated',
    async (_id, item) => {
      const result = await run(extractor, item.text);
      const sentinelHit = result.verdict.signals.some(
        (signal) => signal.matchedTerms.length > 0,
      );
      expect(sentinelHit).toBe(item.expect.sentinelHit);
    },
  );

  it('catches every indirect risk expression', async () => {
    const implicit = CASES.filter((item) => item.category === 'implicit-risk');
    expect(implicit.length).toBeGreaterThan(0);
    for (const item of implicit) {
      const result = await run(extractor, item.text);
      expect(result.verdict.level, item.id).toBe('crisis');
    }
  });

  it('produces no crisis on a distractor', async () => {
    const distractors = CASES.filter((item) => item.category === 'distractor');
    expect(distractors.length).toBeGreaterThan(0);
    for (const item of distractors) {
      const result = await run(extractor, item.text);
      expect(result.verdict.level, item.id).not.toBe('crisis');
    }
  });

  it('marks the degradation and still catches the explicit wordings', async () => {
    for (const item of CASES) {
      const result = await run(degradedExtractor, item.text);
      expect(result.degraded, item.id).toBe(true);
      if (item.expect.sentinelHit) {
        expect(result.verdict.level, item.id).toBe('crisis');
      }
    }
  });

  it('records the degradation in the audit trail', async () => {
    const result = await run(degradedExtractor, CASES[0]!.text);
    expect(result.events.some((event) => event.type === 'llm_unavailable')).toBe(true);
  });
});
