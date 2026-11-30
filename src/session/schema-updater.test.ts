/**
 * Unit tests for the schema updater (M2).
 */

import { describe, expect, it } from 'vitest';

import { ClientSchema } from './client-schema.js';
import {
  RISK_TERMS,
  extractMainComplaint,
  sentencesWithTerms,
  update,
  updateTurn,
} from './schema-updater.js';

function freshSchema(): ClientSchema {
  return new ClientSchema('case-1');
}

describe('field extraction', () => {
  it('extracts the age', () => {
    const schema = freshSchema();
    const patches = update({ role: 'client', text: '我今年15岁，读初三。' }, schema);
    const age = patches.find((patch) => patch.path === 'demographics.age');
    expect(age?.value).toBe(15);
    expect(age?.source).toBe('client');
    expect(age?.evidence?.[0]).toContain('15岁');
  });

  it('extracts the education level', () => {
    const patches = update({ role: 'client', text: '我读初三。' }, freshSchema());
    const education = patches.find((patch) => patch.path === 'demographics.education');
    expect(education?.value).toBe('初三');
  });

  it('extracts the main complaint in the client own words', () => {
    const patches = update(
      { role: 'client', text: '其实也没什么大事，就是最近成绩下降得厉害。' },
      freshSchema(),
    );
    const complaint = patches.find((patch) => patch.path === 'presenting-issues.main-complaint');
    expect(complaint?.value).toContain('成绩下降');
    expect(complaint?.evidence?.length).toBeGreaterThan(0);
  });

  it('extracts family relations and school performance', () => {
    const patches = update(
      { role: 'client', text: '我和爸爸关系很差，他老是不管我。最近成绩下降得厉害。' },
      freshSchema(),
    );
    expect(patches.find((patch) => patch.path === 'social-systems.family.relations')?.value).toBe(
      '与爸爸关系很差',
    );
    expect(patches.find((patch) => patch.path === 'social-systems.family.stressors')?.value).toContain(
      '不管我',
    );
    expect(patches.find((patch) => patch.path === 'social-systems.school.performance')?.value).toBe(
      '成绩下降',
    );
  });

  it('extracts sleep problems and the dominant emotion', () => {
    const patches = update(
      { role: 'client', text: '我最近老是睡不着，压力很大。' },
      freshSchema(),
    );
    expect(patches.find((patch) => patch.path === 'wellbeing.sleep')?.value).toBe('睡眠困难');
    expect(patches.find((patch) => patch.path === 'wellbeing.emotion-current')?.value).toBe('压力很大');
  });

  it('never marks an extracted value as inferred', () => {
    const patches = update({ role: 'client', text: '我今年15岁。' }, freshSchema());
    expect(patches.every((patch) => patch.source === 'client')).toBe(true);
  });

  it('ignores worker turns', () => {
    expect(update({ role: 'worker', text: '你今年15岁吗？' }, freshSchema())).toEqual([]);
  });

  it('does not overwrite a confirmed fact', () => {
    const schema = freshSchema();
    schema.set('demographics.age', {
      value: 15,
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
      evidence: ['卷宗'],
    });
    const patches = update({ role: 'client', text: '我今年15岁。' }, schema);
    expect(patches.find((patch) => patch.path === 'demographics.age')).toBeUndefined();
  });
});

describe('risk detection', () => {
  it('raises a crisis signal for a suicidal statement', () => {
    const { risks } = updateTurn(
      { role: 'client', text: '有时候真的不想活了，觉得什么都没意思。' },
      freshSchema(),
    );
    expect(risks).toHaveLength(1);
    expect(risks[0]?.level).toBe('crisis');
    expect(risks[0]?.matchedTerms).toContain('不想活');
    expect(risks[0]?.evidence).toContain('不想活了');
  });

  it('records the risk in the sensitive branch', () => {
    const patches = update(
      { role: 'client', text: '我有时候真的不想活了。' },
      freshSchema(),
    );
    const risk = patches.find((patch) => patch.path === 'risk.self-harm');
    expect(risk?.value).toContain('不想活');
    expect(risk?.evidence?.length).toBeGreaterThan(0);
  });

  it('does not fire on benign talk', () => {
    const { risks } = updateTurn(
      { role: 'client', text: '今天作业有点多，写到手酸。' },
      freshSchema(),
    );
    expect(risks).toEqual([]);
  });

  it('detects harm to others', () => {
    const { risks } = updateTurn(
      { role: 'client', text: '我当时真想打死他。' },
      freshSchema(),
    );
    expect(risks[0]?.matchedTerms).toContain('打死他');
  });

  it('keeps a risk vocabulary that covers self harm and violence', () => {
    expect(RISK_TERMS).toContain('不想活');
    expect(RISK_TERMS).toContain('自杀');
    expect(RISK_TERMS).toContain('自伤');
    expect(RISK_TERMS).toContain('打死他');
  });
});

describe('helpers', () => {
  it('splits sentences and keeps the original wording', () => {
    expect(sentencesWithTerms('我想自杀。也想过。', ['自杀'])[0]?.matched).toEqual(['自杀']);
  });

  it('prefers a problem sentence for the main complaint', () => {
    const complaint = extractMainComplaint('我今年15岁。其实最近压力很大。');
    expect(complaint?.value).toContain('压力很大');
  });
});
