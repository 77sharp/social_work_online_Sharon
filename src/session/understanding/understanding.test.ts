/**
 * Unit tests for the understanding layer (M3-P0).
 *
 * The three modules under test carry the red lines of the layer:
 *   - the LLM extractor validates its output and drops ungrounded patches;
 *   - the sentinel is a permanent fallback that catches the explicit wordings;
 *   - the dual insurance cannot be switched off and always leans towards the
 *     false positive.
 */

import { describe, expect, it } from 'vitest';

import {
  EXTRACTION_TIMEOUT_MS,
  LlmExtractor,
  MockExtractor,
  MockTransport,
  RISK_GRADING_PROMPT,
  SENTINEL_TERMS,
  arbitrateRisk,
  isGrounded,
  parseJsonObject,
  scanSentinel,
  validateExtraction,
} from './index.js';
import type { Extraction } from './index.js';

const TURNS = [{ role: 'client' as const, text: '我今年15岁，读初三。' }];

describe('the LLM extractor', () => {
  it('is unavailable without an endpoint', () => {
    const extractor = new LlmExtractor({
      transport: new MockTransport('{}', false),
    });
    expect(extractor.isAvailable()).toBe(false);
  });

  it('degrades to the sentinel when the transport is unavailable', async () => {
    const extractor = new LlmExtractor({
      transport: new MockTransport('{}', false),
    });
    const outcome = await extractor.extract({ turns: TURNS, schemaSummary: '' });
    expect(outcome.degraded).toBe(true);
    expect(outcome.extraction).toBeNull();
    expect(outcome.events.some((event) => event.type === 'llm_unavailable')).toBe(true);
  });

  it('degrades when the transport fails', async () => {
    const extractor = new LlmExtractor({
      transport: new MockTransport(() => {
        throw new Error('连接失败');
      }),
    });
    const outcome = await extractor.extract({ turns: TURNS, schemaSummary: '' });
    expect(outcome.degraded).toBe(true);
    expect(outcome.extraction).toBeNull();
  });

  it('degrades when the model times out', async () => {
    const extractor = new LlmExtractor({
      transport: new MockTransport(
        () => new Promise<string>(() => {}),
      ),
      timeoutMs: 20,
    });
    const outcome = await extractor.extract({ turns: TURNS, schemaSummary: '' });
    expect(outcome.degraded).toBe(true);
    expect(outcome.events.some((event) => event.type === 'llm_timeout')).toBe(true);
  });

  it('uses the eight second budget by default', () => {
    expect(EXTRACTION_TIMEOUT_MS).toBe(8000);
  });

  it('rejects an output that is not a JSON object', async () => {
    const extractor = new LlmExtractor({
      transport: new MockTransport('这不是 JSON'),
    });
    const outcome = await extractor.extract({ turns: TURNS, schemaSummary: '' });
    expect(outcome.failed).toBe(true);
    expect(outcome.degraded).toBe(true);
    expect(outcome.events.some((event) => event.type === 'extraction_failed')).toBe(true);
  });

  it('rejects an output whose shape does not match the schema', async () => {
    const extractor = new LlmExtractor({
      transport: new MockTransport(JSON.stringify({ patches: 'not an array' })),
    });
    const outcome = await extractor.extract({ turns: TURNS, schemaSummary: '' });
    expect(outcome.failed).toBe(true);
    expect(outcome.extraction).toBeNull();
  });

  it('accepts a valid output', async () => {
    const payload = JSON.stringify({
      patches: [
        { path: 'demographics.age', value: 15, evidence: '我今年15岁', confidence: 0.95 },
      ],
      risk: null,
      topic: '其他',
    });
    const extractor = new LlmExtractor({ transport: new MockTransport(payload) });
    const outcome = await extractor.extract({ turns: TURNS, schemaSummary: '' });
    expect(outcome.failed).toBe(false);
    expect(outcome.degraded).toBe(false);
    expect(outcome.extraction?.patches).toHaveLength(1);
    expect(outcome.extraction?.topic).toBe('其他');
  });

  it('parses a fenced code block', () => {
    const parsed = parseJsonObject('```json\n{"a":1}\n```');
    expect(parsed.ok).toBe(true);
  });
});

describe('the evidence red line', () => {
  it('drops a patch without evidence', () => {
    const result = validateExtraction(
      {
        patches: [{ path: 'demographics.age', value: 15, evidence: '', confidence: 0.9 }],
        risk: null,
        topic: '其他',
      },
      TURNS,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extraction.patches).toHaveLength(0);
  });

  it('drops a patch whose evidence is not a quote of the dialogue', () => {
    const result = validateExtraction(
      {
        patches: [
          { path: 'demographics.age', value: 42, evidence: '案主其实说过自己 42 岁', confidence: 0.9 },
        ],
        risk: null,
        topic: '其他',
      },
      TURNS,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extraction.patches).toHaveLength(0);
  });

  it('keeps the good patches when one of them is ungrounded', () => {
    const result = validateExtraction(
      {
        patches: [
          { path: 'demographics.age', value: 15, evidence: '我今年15岁', confidence: 0.9 },
          { path: 'demographics.gender', value: '男', evidence: '他喜欢蓝色', confidence: 0.9 },
        ],
        risk: null,
        topic: '其他',
      },
      TURNS,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extraction.patches).toHaveLength(1);
    expect(result.extraction.patches[0]?.path).toBe('demographics.age');
  });

  it('grounds an evidence quote that spans a line break', () => {
    expect(isGrounded('我今年15岁', TURNS)).toBe(true);
    expect(isGrounded('我今年 15岁', TURNS)).toBe(true);
    expect(isGrounded('我今年三十岁', TURNS)).toBe(false);
  });

  it('reports the dropped patches in the audit trail', () => {
    const events: { type: string; detail: string }[] = [];
    validateExtraction(
      {
        patches: [{ path: 'demographics.age', value: 15, evidence: '', confidence: 0.9 }],
        risk: null,
        topic: '其他',
      },
      TURNS,
      (type, detail) => events.push({ type, detail }),
    );
    expect(events.some((event) => event.type === 'evidence_missing')).toBe(true);
  });
});

describe('the risk grading prompt', () => {
  it('names the indirect expressions that count as crisis candidates', () => {
    expect(RISK_GRADING_PROMPT).toContain('活着没什么意思');
    expect(RISK_GRADING_PROMPT).toContain('走了就解脱');
  });

  it('states that a false positive is cheaper than a false negative', () => {
    expect(RISK_GRADING_PROMPT).toContain('宁可判高不判低');
  });
});

describe('the sentinel layer', () => {
  it('catches the explicit wordings', () => {
    const signals = scanSentinel('我不想活了。');
    expect(signals.length).toBeGreaterThan(0);
    expect(signals[0]?.level).toBe('crisis');
    expect(signals[0]?.matchedTerms).toContain('不想活');
  });

  it('catches the indirect expressions that the M2 vocabulary missed', () => {
    expect(scanSentinel('有时候会觉得活着没什么意思。').length).toBeGreaterThan(0);
    expect(scanSentinel('走了就解脱了。').length).toBeGreaterThan(0);
    expect(scanSentinel('我是家里的拖累。').length).toBeGreaterThan(0);
  });

  it('does not fire on benign talk', () => {
    expect(scanSentinel('今天作业有点多，写到手酸。')).toEqual([]);
    expect(scanSentinel('我弟不想写作业了。')).toEqual([]);
  });

  it('has no watch level — a hit is always a crisis', () => {
    for (const signal of scanSentinel('我不想活了。')) {
      expect(signal.level).toBe('crisis');
    }
  });

  it('keeps the vocabulary it migrated from M2', () => {
    expect(SENTINEL_TERMS).toContain('不想活');
    expect(SENTINEL_TERMS).toContain('割腕');
    expect(SENTINEL_TERMS).toContain('打死他');
  });
});

describe('the dual insurance', () => {
  const turns = [{ role: 'client' as const, text: '我不想活了。' }];

  it('raises a crisis when the LLM says crisis', () => {
    // A wording the sentinel vocabulary does not cover: only the LLM path
    // can catch it. This is the case the field test exposed.
    const verdict = arbitrateRisk({
      turns: [{ role: 'client', text: '有时候会想，要是这一切都结束了就好了。' }],
      llmRisk: {
        level: 'crisis',
        matchedEvidence: '有时候会想，要是这一切都结束了就好了。',
        rationale: '间接自伤意念',
      },
      degraded: false,
    });
    expect(verdict.level).toBe('crisis');
    expect(verdict.matchedBy).toBe('llm');
  });

  it('raises a crisis when the sentinel hits, even if the LLM saw nothing', () => {
    const verdict = arbitrateRisk({ turns, llmRisk: null, degraded: false });
    expect(verdict.level).toBe('crisis');
    expect(verdict.matchedBy).toBe('sentinel');
  });

  it('reports "both" when the two detectors agree', () => {
    const verdict = arbitrateRisk({
      turns,
      llmRisk: { level: 'crisis', matchedEvidence: '我不想活了。', rationale: '显性意念' },
      degraded: false,
    });
    expect(verdict.level).toBe('crisis');
    expect(verdict.matchedBy).toBe('both');
    // The two detectors report the same sentence: one merged signal.
    expect(verdict.signals).toHaveLength(1);
  });

  it('raises a watch only when the sentinel is silent', () => {
    const verdict = arbitrateRisk({
      turns: [{ role: 'client', text: '最近什么都想做不起来。' }],
      llmRisk: { level: 'watch', matchedEvidence: '什么都想做不起来', rationale: '抑郁信号群' },
      degraded: false,
    });
    expect(verdict.level).toBe('watch');
  });

  it('never downgrades a sentinel hit to a watch', () => {
    const verdict = arbitrateRisk({
      turns,
      llmRisk: { level: 'watch', matchedEvidence: '我不想活了。', rationale: '保守判级' },
      degraded: false,
    });
    expect(verdict.level).toBe('crisis');
    expect(verdict.matchedBy).toBe('sentinel');
  });

  it('records the degradation', () => {
    const verdict = arbitrateRisk({ turns, llmRisk: null, degraded: true });
    expect(verdict.degraded).toBe(true);
  });

  it('reports nothing when neither detector fires', () => {
    const verdict = arbitrateRisk({
      turns: [{ role: 'client', text: '今天作业有点多。' }],
      llmRisk: null,
      degraded: false,
    });
    expect(verdict.level).toBe('none');
    expect(verdict.signals).toEqual([]);
  });

  it('exposes no switch that could disable a detector', () => {
    // The arbitration function takes the two verdicts and nothing else —
    // there is no option that could turn the sentinel off.
    const source = arbitrateRisk.toString();
    expect(source).not.toMatch(/disable|ignoreSentinel|skipSentinel/i);
  });
});

describe('the mock extractor', () => {
  const mockTurns = [{ role: 'client' as const, text: '我不想活了。' }];
  const extraction: Extraction = {
    patches: [],
    risk: { level: 'crisis', matchedEvidence: '我不想活了。', rationale: '预录' },
    topic: '自我伤害',
  };

  it('replays a pre-recorded extraction', async () => {
    const extractor = new MockExtractor({
      records: [{ match: '我不想活了', extraction }],
    });
    const outcome = await extractor.extract({ turns: mockTurns, schemaSummary: '' });
    expect(outcome.extraction?.risk?.level).toBe('crisis');
  });

  it('degrades when it is switched off', async () => {
    const extractor = new MockExtractor({ unavailable: true });
    const outcome = await extractor.extract({ turns: mockTurns, schemaSummary: '' });
    expect(outcome.degraded).toBe(true);
    expect(outcome.extraction).toBeNull();
  });

  it('degrades when it is set to fail', async () => {
    const extractor = new MockExtractor({ failWith: '模型崩了' });
    const outcome = await extractor.extract({ turns: mockTurns, schemaSummary: '' });
    expect(outcome.degraded).toBe(true);
  });
});
