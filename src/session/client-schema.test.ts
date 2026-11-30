/**
 * Unit tests for the client schema (M2).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ClientSchema,
  FIELD_DEFINITIONS,
  INFERRED_CONFIDENCE_CEILING,
  SchemaViolationError,
} from './client-schema.js';

describe('schema shape', () => {
  it('covers all nine dimensions', () => {
    const dimensions = new Set(FIELD_DEFINITIONS.map((field) => field.dimension));
    expect([...dimensions].sort()).toEqual([
      'case-record',
      'context',
      'demographics',
      'meta',
      'presenting-issues',
      'risk',
      'social-systems',
      'strengths',
      'wellbeing',
    ]);
  });

  it('pre-defines every field, so null means "not collected yet"', () => {
    const schema = new ClientSchema('case-1');
    expect(schema.get('demographics.age')?.value).toBeNull();
    expect(schema.get('demographics.age')?.status).toBe('uncollected');
    expect(schema.get('risk.self-harm')?.status).toBe('uncollected');
  });

  it('marks the risk branch as sensitive and confidential', () => {
    const schema = new ClientSchema('case-1');
    expect(schema.definition('risk.self-harm')?.sensitive).toBe(true);
    expect(schema.definition('risk.self-harm')?.confidentiality).toBe('crisis-only');
  });
});

describe('write and read', () => {
  it('stores a value with its metadata', () => {
    const schema = new ClientSchema('case-1');
    schema.set('demographics.age', {
      value: 15,
      status: 'collecting',
      source: 'client',
      confidence: 0.9,
      evidence: ['我今年15岁'],
    });
    expect(schema.getValue('demographics.age')).toBe(15);
    expect(schema.get('demographics.age')?.source).toBe('client');
    expect(schema.get('demographics.age')?.evidence).toEqual(['我今年15岁']);
  });

  it('rejects unknown fields', () => {
    const schema = new ClientSchema('case-1');
    expect(() => schema.set('does.not.exist', { value: 1 })).toThrow(SchemaViolationError);
  });
});

describe('inference is never silently promoted to fact', () => {
  it('refuses to promote an inferred value to confirmed', () => {
    const schema = new ClientSchema('case-1');
    schema.set('demographics.occupation', {
      value: '学生',
      status: 'uncertain',
      source: 'inferred',
      confidence: 0.6,
    });
    expect(() =>
      schema.set('demographics.occupation', { status: 'confirmed' }),
    ).toThrow(SchemaViolationError);
    expect(schema.get('demographics.occupation')?.status).toBe('uncertain');
  });

  it('rejects inferred values with a confidence of 0.8 or more', () => {
    const schema = new ClientSchema('case-1');
    expect(() =>
      schema.set('demographics.occupation', {
        value: '学生',
        source: 'inferred',
        confidence: INFERRED_CONFIDENCE_CEILING,
      }),
    ).toThrow(SchemaViolationError);
  });

  it('allows an explicit confirmation with evidence', () => {
    const schema = new ClientSchema('case-1');
    schema.set('demographics.occupation', {
      value: '学生',
      status: 'uncertain',
      source: 'inferred',
      confidence: 0.6,
    });
    const confirmed = schema.confirm('demographics.occupation', ['案主自述：我读初三']);
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.evidence).toEqual(['案主自述：我读初三']);
  });

  it('refuses a confirmation without evidence', () => {
    const schema = new ClientSchema('case-1');
    expect(() => schema.confirm('demographics.age', [])).toThrow(SchemaViolationError);
  });
});

describe('report', () => {
  it('prefixes inferred values and shows their confidence', () => {
    const schema = new ClientSchema('case-1');
    schema.set('demographics.occupation', {
      value: '学生',
      status: 'uncertain',
      source: 'inferred',
      confidence: 0.6,
    });
    schema.set('demographics.age', {
      value: 15,
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
      evidence: ['卷宗'],
    });
    const report = schema.toReport();
    expect(report).toContain('[推断]');
    expect(report).toContain('置信度 0.60');
    expect(report).toContain('年龄：15');
    // The confirmed value carries no inference marker.
    expect(report).not.toContain('[推断] 年龄');
  });

  it('flags the confidentiality of restricted fields', () => {
    const schema = new ClientSchema('case-1');
    schema.set('risk.self-harm', {
      value: '自伤意念',
      status: 'collecting',
      source: 'client',
      confidence: 0.9,
    });
    expect(schema.toReport()).toContain('危机升级专用');
  });
});

describe('serialisation and persistence', () => {
  it('round-trips through JSON', () => {
    const schema = new ClientSchema('case-1');
    schema.set('demographics.age', { value: 15, status: 'collecting', source: 'client', confidence: 0.9 });
    const restored = new ClientSchema('case-1');
    restored.load(schema.toJSON());
    expect(restored.getValue('demographics.age')).toBe(15);
    expect(restored.get('demographics.age')?.source).toBe('client');
  });

  it('saves and loads from data/clients/<id>/schema.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'schema-persist-'));
    try {
      const schema = new ClientSchema('case-42');
      schema.set('demographics.age', { value: 15, status: 'collecting', source: 'client', confidence: 0.9 });
      const file = schema.save(dir);
      expect(file.endsWith('case-42/schema.json')).toBe(true);
      const restored = ClientSchema.loadFromFile('case-42', dir);
      expect(restored.getValue('demographics.age')).toBe(15);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
