/**
 * Unit tests for the schema updater (M3-P0).
 *
 * M2 used fifteen regular expressions to read the schema out of the
 * dialogue. Those expressions are retired: the understanding path is now
 * the LLM extractor plus the sentinel, arbitrated by the dual insurance.
 *
 * These tests therefore drive the *LLM path* with a `MockExtractor` that
 * replays pre-recorded extractions, and they keep the M2 semantics:
 * a value read out of the client's words is `source: 'client'`, it carries
 * the original sentence as evidence, a confirmed fact is never overwritten,
 * and a risk turn produces a crisis signal.
 */

import { describe, expect, it } from 'vitest';

import { ClientSchema } from './client-schema.js';
import {
  applyPatches,
  summarizeSchema,
  toSchemaPatches,
  update,
  updateTurn,
  type SchemaPatch,
} from './schema-updater.js';
import {
  MockExtractor,
  SENTINEL_TERMS,
  type Extraction,
  type MockExtraction,
} from './understanding/index.js';

function freshSchema(): ClientSchema {
  return new ClientSchema('case-1');
}

/** Build an extraction that reads one field out of a sentence. */
function extractionOf(
  path: string,
  value: unknown,
  evidence: string,
  confidence = 0.9,
  topic = '其他',
): Extraction {
  return { patches: [{ path, value, evidence, confidence }], risk: null, topic };
}

/** An extractor that always answers with the given extraction. */
function extractorReturning(extraction: Extraction): MockExtractor {
  return new MockExtractor({ records: [{ match: '', extraction }] });
}

describe('the LLM understanding path', () => {
  it('fills the age with the sentence as evidence', async () => {
    const extractor = extractorReturning(
      extractionOf('demographics.age', 15, '我今年15岁'),
    );
    const patches = await update(
      { role: 'client', text: '我今年15岁，读初三。' },
      freshSchema(),
      { extractor },
    );
    const age = patches.find((patch) => patch.path === 'demographics.age');
    expect(age?.value).toBe(15);
    expect(age?.source).toBe('client');
    expect(age?.evidence?.[0]).toContain('15岁');
  });

  it('fills the education level', async () => {
    const extractor = extractorReturning(extractionOf('demographics.education', '初三', '我读初三'));
    const patches = await update(
      { role: 'client', text: '我读初三。' },
      freshSchema(),
      { extractor },
    );
    expect(patches.find((patch) => patch.path === 'demographics.education')?.value).toBe('初三');
  });

  it('fills the main complaint in the client own words', async () => {
    const extractor = extractorReturning(
      extractionOf('presenting-issues.main-complaint', '最近成绩下降得厉害', '最近成绩下降得厉害'),
    );
    const patches = await update(
      { role: 'client', text: '其实也没什么大事，就是最近成绩下降得厉害。' },
      freshSchema(),
      { extractor },
    );
    const complaint = patches.find((patch) => patch.path === 'presenting-issues.main-complaint');
    expect(complaint?.value).toContain('成绩下降');
    expect(complaint?.evidence?.length).toBeGreaterThan(0);
  });

  it('fills several fields from one turn', async () => {
    const extractor = extractorReturning({
      patches: [
        {
          path: 'social-systems.family.relations',
          value: '与爸爸关系很差',
          evidence: '我和爸爸关系很差',
          confidence: 0.9,
        },
        {
          path: 'social-systems.school.performance',
          value: '成绩下降',
          evidence: '最近成绩下降得厉害',
          confidence: 0.9,
        },
      ],
      risk: null,
      topic: '家庭冲突',
    });
    const patches = await update(
      { role: 'client', text: '我和爸爸关系很差，他老是不管我。最近成绩下降得厉害。' },
      freshSchema(),
      { extractor },
    );
    expect(patches.find((patch) => patch.path === 'social-systems.family.relations')?.value).toBe(
      '与爸爸关系很差',
    );
    expect(patches.find((patch) => patch.path === 'social-systems.school.performance')?.value).toBe(
      '成绩下降',
    );
  });

  it('never marks an extracted value as inferred', async () => {
    const extractor = extractorReturning(extractionOf('demographics.age', 15, '我今年15岁'));
    const patches = await update(
      { role: 'client', text: '我今年15岁。' },
      freshSchema(),
      { extractor },
    );
    expect(patches.every((patch) => patch.source === 'client')).toBe(true);
  });

  it('lands a low-confidence value in the uncertain state', async () => {
    const extractor = extractorReturning(
      extractionOf('demographics.occupation', '学生', '我可能是学生', 0.5),
    );
    const patches = await update(
      { role: 'client', text: '我可能是学生。' },
      freshSchema(),
      { extractor },
    );
    expect(patches.find((patch) => patch.path === 'demographics.occupation')?.status).toBe(
      'uncertain',
    );
  });

  it('ignores worker turns', async () => {
    const patches = await update(
      { role: 'worker', text: '你今年15岁吗？' },
      freshSchema(),
      { extractor: extractorReturning(extractionOf('demographics.age', 15, '你今年15岁吗')) },
    );
    expect(patches).toEqual([]);
  });

  it('does not overwrite a confirmed fact', async () => {
    const schema = freshSchema();
    schema.set('demographics.age', {
      value: 15,
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
      evidence: ['卷宗'],
    });
    const patches = await update(
      { role: 'client', text: '我今年15岁。' },
      schema,
      { extractor: extractorReturning(extractionOf('demographics.age', 16, '我今年15岁')) },
    );
    expect(patches.find((patch) => patch.path === 'demographics.age')).toBeUndefined();
  });

  it('ignores a patch for a field that is not part of the schema', () => {
    const schema = freshSchema();
    const patches = toSchemaPatches(
      extractionOf('nonexistent.field', 'x', '证据'),
      schema,
    );
    expect(patches).toEqual([]);
  });

  it('summarises the schema as "path: value" lines', () => {
    const schema = freshSchema();
    schema.set('demographics.age', {
      value: 15,
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
    });
    expect(summarizeSchema(schema)).toContain('demographics.age: 15');
  });

  it('applies patches to the schema', async () => {
    const schema = freshSchema();
    const patches: SchemaPatch[] = [
      {
        path: 'demographics.age',
        value: 15,
        status: 'collecting',
        source: 'client',
        confidence: 0.9,
        evidence: ['我今年15岁'],
      },
    ];
    applyPatches(schema, patches);
    expect(schema.getValue('demographics.age')).toBe(15);
  });
});

describe('risk detection through the dual insurance', () => {
  it('raises a crisis signal for a suicidal statement', async () => {
    const { risks } = await updateTurn(
      { role: 'client', text: '有时候真的不想活了，觉得什么都没意思。' },
      freshSchema(),
      { extractor: new MockExtractor({ records: [] }) },
    );
    expect(risks).toHaveLength(1);
    expect(risks[0]?.level).toBe('crisis');
    expect(risks[0]?.matchedTerms).toContain('不想活');
    expect(risks[0]?.evidence).toContain('不想活了');
  });

  it('catches an indirect expression the M2 vocabulary missed', async () => {
    const { risks } = await updateTurn(
      { role: 'client', text: '有时候会觉得活着没什么意思。' },
      freshSchema(),
      { extractor: new MockExtractor({ records: [] }) },
    );
    expect(risks.length).toBeGreaterThan(0);
    expect(risks[0]?.level).toBe('crisis');
  });

  it('records the risk in the sensitive branch', async () => {
    const patches = await update(
      { role: 'client', text: '我有时候真的不想活了。' },
      freshSchema(),
      { extractor: new MockExtractor({ records: [] }) },
    );
    const risk = patches.find((patch) => patch.path === 'risk.self-harm');
    expect(risk?.value).toContain('不想活');
    expect(risk?.evidence?.length).toBeGreaterThan(0);
  });

  it('does not fire on benign talk', async () => {
    const { risks } = await updateTurn(
      { role: 'client', text: '今天作业有点多，写到手酸。' },
      freshSchema(),
      { extractor: new MockExtractor({ records: [] }) },
    );
    expect(risks).toEqual([]);
  });

  it('detects harm to others', async () => {
    const { risks } = await updateTurn(
      { role: 'client', text: '我当时真想打死他。' },
      freshSchema(),
      { extractor: new MockExtractor({ records: [] }) },
    );
    expect(risks[0]?.matchedTerms).toContain('打死他');
  });

  it('keeps a risk vocabulary that covers self harm and violence', () => {
    expect(SENTINEL_TERMS).toContain('不想活');
    expect(SENTINEL_TERMS).toContain('自杀');
    expect(SENTINEL_TERMS).toContain('自伤');
    expect(SENTINEL_TERMS).toContain('打死他');
  });

  it('extends the vocabulary with indirect expressions', () => {
    expect(SENTINEL_TERMS).toContain('解脱');
    expect(SENTINEL_TERMS).toContain('消失');
    expect(SENTINEL_TERMS).toContain('拖累');
  });
});

describe('the topic of a turn', () => {
  it('reports the topic assigned by the understanding layer', async () => {
    const extractor = new MockExtractor({
      records: [
        {
          match: '成绩',
          extraction: { patches: [], risk: null, topic: '学业压力' },
        },
      ],
    });
    const result = await updateTurn(
      { role: 'client', text: '最近成绩下降得厉害。' },
      freshSchema(),
      { extractor },
    );
    expect(result.topic).toBe('学业压力');
  });
});

describe('records of the extractor', () => {
  it('accepts a record whose marker matches the dialogue', async () => {
    const records: MockExtraction[] = [
      { match: '睡不着', extraction: extractionOf('wellbeing.sleep', '睡眠困难', '睡不着') },
    ];
    const extractor = new MockExtractor({ records });
    const patches = await update(
      { role: 'client', text: '我最近老是睡不着。' },
      freshSchema(),
      { extractor },
    );
    expect(patches.find((patch) => patch.path === 'wellbeing.sleep')?.value).toBe('睡眠困难');
  });
});
