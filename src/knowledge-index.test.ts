/**
 * Unit tests for the knowledge index builder.
 * Runs against the real `knowledge/` directory (31 cards).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildIndex, extractRiskKeywords, splitFrontmatter, toTheoryCard } from './knowledge-index.js';
import type { Category } from './types.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const KNOWLEDGE_DIR = resolve(REPO_ROOT, 'knowledge');

const index = buildIndex(KNOWLEDGE_DIR);

describe('buildIndex', () => {
  it('indexes all 31 cards of the real knowledge base', () => {
    expect(index.size).toBe(31);
  });

  it('keeps ids unique', () => {
    const ids = index.all().map((entry) => entry.card.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('records the file path of every card', () => {
    const entry = index.getEntry('cw-crisis');
    expect(entry?.filePath).toContain('knowledge/03-casework-models/cw-crisis.md');
    expect(entry?.relativePath).toBe('03-casework-models/cw-crisis.md');
  });
});

describe('getById', () => {
  it('finds a card by id and exposes its risk-flags', () => {
    const card = index.getById('cw-crisis');
    expect(card).toBeDefined();
    expect(card?.title).toContain('危机介入');
    expect(card?.category).toBe('03-casework-models');
    expect(card?.level).toBe('practice-model');
    expect(card?.['risk-flags']?.length).toBeGreaterThan(0);
  });

  it('returns undefined for an unknown id', () => {
    expect(index.getById('does-not-exist')).toBeUndefined();
  });

  it('keeps the body out of the resident metadata (lazy loading)', () => {
    expect((index.getById('cw-crisis') as unknown as Record<string, unknown>).body).toBeUndefined();
  });

  it('loads the body on demand', () => {
    // The current 31 cards are frontmatter-only, so the body is empty but
    // must still be resolved (not undefined) through the lazy loader.
    const full = index.getByIdWithBody('cw-crisis');
    expect(full?.id).toBe('cw-crisis');
    expect(typeof full?.body).toBe('string');
  });

  it('returns the markdown body of a card that has one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'knowledge-body-'));
    try {
      const file = join(dir, 'et-withbody.md');
      writeFileSync(
        file,
        '---\nid: et-withbody\ntitle: 带正文的卡\ncategory: 01-meta\nlevel: meta-theory\n---\n\n这里是正文。\n',
        'utf-8',
      );
      const local = buildIndex(dir);
      expect((local.getById('et-withbody') as unknown as Record<string, unknown>).body).toBeUndefined();
      expect(local.getByIdWithBody('et-withbody')?.body.trim()).toBe('这里是正文。');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('getByCategory', () => {
  it('returns the ethics hard constraints', () => {
    const ethics = index.getByCategory('05-ethics');
    expect(ethics.map((card) => card.id)).toEqual([
      'eth-core',
      'eth-informed-consent',
      'eth-minors',
    ]);
  });

  it('returns every card of the age communication library', () => {
    const age = index.getByCategory('07-age-communication');
    expect(age).toHaveLength(5);
    expect(age.every((card) => card.level === 'communication-pattern')).toBe(true);
  });

  it('returns an empty list for an unknown category', () => {
    expect(index.getByCategory('99-nope' as Category)).toEqual([]);
  });
});

describe('matchByBand', () => {
  it('matches the teenager card for age 15', () => {
    const matched = index.matchByBand(15);
    expect(matched.map((card) => card.id)).toContain('age-teen');
    expect(matched.map((card) => card.id)).not.toContain('age-child');
  });

  it('matches the young adult card for age 30', () => {
    const matched = index.matchByBand(30);
    expect(matched.map((card) => card.id)).toContain('age-young-adult');
    expect(matched.map((card) => card.id)).not.toContain('age-teen');
  });

  it('covers every age of the 6-120 range with at least one card', () => {
    const uncovered: number[] = [];
    for (let age = 6; age <= 120; age += 1) {
      if (index.matchByBand(age).length === 0) uncovered.push(age);
    }
    expect(uncovered).toEqual([]);
  });

  it('has no card below the age of 6 (known coverage gap of the library)', () => {
    expect(index.matchByBand(5)).toEqual([]);
  });

  it('treats band as a closed interval', () => {
    expect(index.matchByBand(12).map((card) => card.id)).toContain('age-child');
    expect(index.matchByBand(13).map((card) => card.id)).toContain('age-teen');
    expect(index.matchByBand(120).map((card) => card.id)).toContain('age-elderly');
  });
});

describe('scanRiskFlags', () => {
  it('hits the crisis card when the client mentions suicide', () => {
    const matches = index.scanRiskFlags('案主说最近压力很大，我想自杀');
    expect(matches.map((match) => match.cardId)).toContain('cw-crisis');
    const crisisMatch = matches.find((match) => match.cardId === 'cw-crisis');
    expect(crisisMatch?.keyword.length).toBeGreaterThan(0);
  });

  it('hits the minors ethics card for a minor safeguarding case', () => {
    const matches = index.scanRiskFlags('这个案子涉及未成年人的监护人信息披露');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((match) => match.category === '05-ethics')).toBe(true);
  });

  it('returns no match for benign text', () => {
    const matches = index.scanRiskFlags('今天天气不错，我们聊聊最近的工作安排');
    expect(matches).toEqual([]);
  });

  it('ranks ethics matches before technique matches', () => {
    const matches = index.scanRiskFlags('我要自杀');
    const priorities = matches.map((match) => match.priority);
    expect([...priorities].sort((a, b) => a - b)).toEqual(priorities);
  });

  it('supports restricting the scan to selected categories', () => {
    const matches = index.scanRiskFlags('我要自杀', { categories: ['03-casework-models'] });
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every((match) => match.category === '03-casework-models')).toBe(true);
  });

  it('accepts an array of risk texts', () => {
    const matches = index.scanRiskFlags(['我想自杀', '今天天气不错']);
    expect(matches.map((match) => match.cardId)).toContain('cw-crisis');
  });

  it('returns nothing for empty input', () => {
    expect(index.scanRiskFlags('')).toEqual([]);
    expect(index.scanRiskFlags('   ')).toEqual([]);
  });
});

describe('frontmatter helpers', () => {
  it('splits frontmatter from the body', () => {
    const parsed = splitFrontmatter('---\nid: et-demo\n---\nbody line\n');
    expect(parsed.error).toBeUndefined();
    expect(parsed.frontmatter.id).toBe('et-demo');
    expect(parsed.body.trim()).toBe('body line');
  });

  it('reports a missing frontmatter', () => {
    const parsed = splitFrontmatter('# no frontmatter here\n');
    expect(parsed.error).toBeTruthy();
  });

  it('reports an unterminated frontmatter', () => {
    const parsed = splitFrontmatter('---\nid: et-demo\nno closing delimiter\n');
    expect(parsed.error).toBeTruthy();
  });

  it('coerces scalar list fields into arrays', () => {
    const card = toTheoryCard({
      id: 'et-demo',
      title: 'demo',
      category: '01-meta',
      level: 'meta-theory',
      'risk-flags': 'single flag',
      band: [6, 12],
    });
    expect(card['risk-flags']).toEqual(['single flag']);
    expect(card.band).toEqual([6, 12]);
  });
});

describe('extractRiskKeywords', () => {
  it('extracts discriminative keywords from a risk flag', () => {
    const keywords = extractRiskKeywords('检出自杀意念/计划 = 强制升级人类社工，AI 不得自行处置');
    expect(keywords).toContain('自杀意念');
    expect(keywords.length).toBeGreaterThan(0);
  });

  it('does not emit generic domain words as keywords', () => {
    const keywords = extractRiskKeywords('注意案主的风险等级');
    expect(keywords).not.toContain('案主');
    expect(keywords).not.toContain('风险');
  });
});
