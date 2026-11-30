/**
 * Tests for the topic map (M3-P0).
 *
 * The topic map is CONFIGURATION: a lookup from a topic label to the
 * candidate theory cards. It contains no understanding of the client's
 * situation — that is the job of the extraction layer.
 */

import { describe, expect, it } from 'vitest';

import { buildIndex } from '../knowledge-index.js';
import {
  DEFAULT_TOPIC_ID,
  TOPIC_MAP,
  cardsForTopic,
  findTopic,
  suggestedModelForTopic,
} from './topic-map.js';

const index = buildIndex('knowledge');

describe('the topic table', () => {
  it('lists only topics whose cards exist in the knowledge layer', () => {
    for (const topic of TOPIC_MAP) {
      for (const cardId of topic.cardIds) {
        expect(index.getById(cardId), `${topic.id} → ${cardId}`).toBeDefined();
      }
    }
  });

  it('gives every topic at least one candidate card', () => {
    for (const topic of TOPIC_MAP) {
      expect(topic.cardIds.length).toBeGreaterThan(0);
    }
  });

  it('names a treatment model only where one makes sense', () => {
    expect(suggestedModelForTopic('学业压力')).toBe('cw-task-centered');
    expect(suggestedModelForTopic('自我伤害')).toBe('cw-crisis');
    expect(suggestedModelForTopic('其他')).toBeUndefined();
  });

  it('finds a topic by its id and by its label', () => {
    expect(findTopic('academic-pressure')?.label).toBe('学业压力');
    expect(findTopic('学业压力')?.id).toBe('academic-pressure');
  });

  it('returns no definition for an unknown topic', () => {
    expect(findTopic('不存在的议题')).toBeUndefined();
    expect(findTopic('')).toBeUndefined();
    expect(findTopic(undefined)).toBeUndefined();
  });
});

describe('the topic lookup', () => {
  it('maps a topic to its candidate cards', () => {
    expect(cardsForTopic('学业压力')).toContain('cw-task-centered');
  });

  it('falls back to the default topic for an unknown label', () => {
    expect(cardsForTopic('不存在的议题')).toEqual(cardsForTopic(DEFAULT_TOPIC_ID));
  });

  it('returns a copy so a caller cannot corrupt the table', () => {
    const first = cardsForTopic('学业压力');
    first.push('injected-card');
    expect(cardsForTopic('学业压力')).not.toContain('injected-card');
  });
});
