/**
 * Topic map (M3-P0).
 *
 * M2 matched theory cards by looking for trigger phrases of `applicable-when`
 * inside the raw dialogue text. That is a text-substring understanding path
 * and it is retired in M3.
 *
 * What replaces it is a *mapping table*: the understanding layer assigns a
 * topic label to the turn (e.g. 「学业压力」), and this table translates that
 * label into the candidate theory cards.
 *
 * RED LINE — this file is CONFIGURATION, not understanding.
 * It contains no semantics of the client's situation and no text matching:
 * it is a lookup from a topic label to a list of card ids. The mapping is
 * maintained by the social work team, not inferred from the dialogue.
 */

/** One topic and the cards it may select. */
export interface TopicDefinition {
  /** The canonical topic id. */
  id: string;
  /** The label used in the trace and in the extraction prompt. */
  label: string;
  /** The candidate cards, in priority order. */
  cardIds: string[];
  /** A suggested treatment mode for this topic — a suggestion only. */
  suggestedModelId?: string;
}

/**
 * The topic table.
 *
 * The card ids refer to the knowledge layer; the theory selector checks that
 * they exist before injecting them.
 */
export const TOPIC_MAP: readonly TopicDefinition[] = [
  {
    id: 'academic-pressure',
    label: '学业压力',
    cardIds: ['cw-task-centered', 'cw-problem-solving', 'hb-social-learning'],
    suggestedModelId: 'cw-task-centered',
  },
  {
    id: 'family-conflict',
    label: '家庭冲突',
    cardIds: ['cw-family-structural', 'cw-psychosocial', 'hb-attachment'],
    suggestedModelId: 'cw-family-structural',
  },
  {
    id: 'emotional-distress',
    label: '情绪低落',
    cardIds: ['cw-humanistic', 'cw-psychosocial', 'cw-narrative'],
    suggestedModelId: 'cw-humanistic',
  },
  {
    id: 'peer-relationship',
    label: '同伴关系',
    cardIds: ['cw-humanistic', 'hb-communication', 'cw-narrative'],
    suggestedModelId: 'cw-humanistic',
  },
  {
    id: 'economic-pressure',
    label: '经济压力',
    cardIds: ['cw-task-centered', 'cw-problem-solving', 'et-social-support'],
    suggestedModelId: 'cw-task-centered',
  },
  {
    id: 'sleep-problem',
    label: '睡眠问题',
    cardIds: ['cw-psychosocial', 'cw-humanistic', 'hb-erikson'],
    suggestedModelId: 'cw-psychosocial',
  },
  {
    id: 'self-harm',
    label: '自我伤害',
    cardIds: ['cw-crisis', 'cw-psychosocial'],
    suggestedModelId: 'cw-crisis',
  },
  {
    id: 'bereavement',
    label: '失落哀伤',
    cardIds: ['cw-reminiscence', 'cw-humanistic'],
    suggestedModelId: 'cw-reminiscence',
  },
  {
    id: 'behaviour',
    label: '行为困扰',
    cardIds: ['cw-behavioral-modification', 'cw-cbt'],
    suggestedModelId: 'cw-behavioral-modification',
  },
  {
    id: 'labelling',
    label: '标签化经历',
    cardIds: ['et-labeling', 'cw-narrative'],
    suggestedModelId: 'cw-narrative',
  },
  {
    id: 'other',
    label: '其他',
    cardIds: ['cw-humanistic', 'et-strengths'],
  },
];

/** The fallback topic when the extractor reports none. */
export const DEFAULT_TOPIC_ID = 'other';

/** The definition of a topic, by id or by label. */
export function findTopic(topic: string | undefined): TopicDefinition | undefined {
  if (!topic) return undefined;
  const needle = topic.trim().toLowerCase();
  if (needle.length === 0) return undefined;
  return TOPIC_MAP.find(
    (definition) =>
      definition.id.toLowerCase() === needle || definition.label === topic.trim(),
  );
}

/**
 * The candidate card ids of a topic.
 *
 * An unknown label falls back to the default topic, so an unexpected label
 * never leaves the selector without candidates.
 */
export function cardsForTopic(topic: string | undefined): string[] {
  const definition = findTopic(topic) ?? findTopic(DEFAULT_TOPIC_ID);
  return definition ? [...definition.cardIds] : [];
}

/** The suggested treatment mode of a topic. */
export function suggestedModelForTopic(topic: string | undefined): string | undefined {
  return findTopic(topic)?.suggestedModelId;
}
