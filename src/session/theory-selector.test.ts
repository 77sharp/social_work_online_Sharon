/**
 * Unit tests for the theory selector (M2).
 */

import { describe, expect, it } from 'vitest';

import { buildIndex } from '../knowledge-index.js';
import { ClientSchema } from './client-schema.js';
import { MAX_INJECTED_CARDS, TheorySelector } from './theory-selector.js';

const selector = new TheorySelector(buildIndex('knowledge'));

function schemaWithAge(age: number): ClientSchema {
  const schema = new ClientSchema('case-1');
  schema.set('demographics.age', {
    value: age,
    status: 'collecting',
    source: 'client',
    confidence: 0.9,
  });
  return schema;
}

describe('priority arbitration', () => {
  it('always keeps the ethics hard constraints resident', () => {
    const selection = selector.select(schemaWithAge(15), { text: '今天作业有点多。' }, 'intake');
    expect(selection.ethicalIds).toEqual(['eth-core', 'eth-informed-consent', 'eth-minors']);
    expect(selection.residentIds).toContain('eth-core');
  });

  it('does not inject the ethics cards as full text', () => {
    const selection = selector.select(schemaWithAge(15), { text: '今天作业有点多。' }, 'intake');
    expect(selection.theoryIds).not.toContain('eth-core');
  });

  it('injects at most three cards per turn', () => {
    const selection = selector.select(schemaWithAge(15), { text: '我最近压力很大。' }, 'intake');
    expect(selection.theoryIds.length).toBeLessThanOrEqual(MAX_INJECTED_CARDS);
  });

  it('uses the dominant mode named in the schema', () => {
    const schema = schemaWithAge(15);
    schema.set('case-record.current-mode', {
      value: 'cw-narrative',
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
    });
    const selection = selector.select(schema, { text: '我最近压力很大。' }, 'intervention');
    expect(selection.modeCard?.id).toBe('cw-narrative');
    expect(selection.theoryIds).toContain('cw-narrative');
  });

  it('falls back to the phase default when no mode is recorded', () => {
    const selection = selector.select(schemaWithAge(15), { text: '我最近压力很大。' }, 'assessment');
    expect(selection.modeCard?.id).toBe('cw-psychosocial');
  });

  it('puts a risk-flag match above the current mode', () => {
    const schema = schemaWithAge(15);
    schema.set('case-record.current-mode', {
      value: 'cw-narrative',
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
    });
    const selection = selector.select(schema, { text: '我想自杀。' }, 'intervention');
    expect(selection.riskMatches.length).toBeGreaterThan(0);
    expect(selection.theoryIds[0]).toBe(selection.riskMatches[0]?.cardId);
  });
});

describe('age band matching', () => {
  it('picks the language card of the recorded age', () => {
    const selection = selector.select(schemaWithAge(15), { text: '嗯。' }, 'intake');
    expect(selection.languageCard?.id).toBe('age-teen');
    expect(selection.theoryIds).toContain('age-teen');
  });

  it('picks the child card for a six year old', () => {
    const selection = selector.select(schemaWithAge(6), { text: '嗯。' }, 'intake');
    expect(selection.languageCard?.id).toBe('age-child');
  });

  it('picks the elderly card for a seventy year old', () => {
    const selection = selector.select(schemaWithAge(70), { text: '嗯。' }, 'intake');
    expect(selection.languageCard?.id).toBe('age-elderly');
  });

  it('has no language card without an age', () => {
    const selection = selector.select(new ClientSchema('case-1'), { text: '嗯。' }, 'intake');
    expect(selection.languageCard).toBeUndefined();
  });

  it('feeds the language card parameters into the moves', () => {
    const selection = selector.select(schemaWithAge(15), { text: '嗯。' }, 'intake');
    expect(selection.moves.join(' ')).toContain('平视语气');
  });
});

describe('feature matching', () => {
  it('matches a card through its applicable-when triggers', () => {
    const schema = schemaWithAge(15);
    schema.set('case-record.current-mode', {
      value: 'cw-task-centered',
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
    });
    const selection = selector.select(schema, { text: '我最近睡眠不好，睡不着。' }, 'intake');
    expect(selection.theoryIds.length).toBeGreaterThan(0);
  });
});
