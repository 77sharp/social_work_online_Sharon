/**
 * Theory selector (M2 → M3-P0).
 *
 * Implements the five retrieval paths of docs/indexing.md and their priority
 * arbitration:
 *
 *   hard-constraint (05) > risk-flag match > current mode > feature match
 *   (incl. age band) > meta-theory lens
 *
 * At most three cards are injected as full text per turn; the ethics cards
 * stay resident as index rows and only contribute their risk flags.
 *
 * M3 change: the fourth path no longer matches trigger phrases inside the
 * raw dialogue text (that was a text-substring understanding path). It now
 * consumes the `Extraction.topic` assigned by the understanding layer and
 * looks the candidate cards up in `topic-map.ts` — a configuration table,
 * not an understanding path.
 */

import { buildIndex, type KnowledgeIndex } from '../knowledge-index.js';
import type { Category, RiskFlagMatch, TheoryCard } from '../types.js';
import type { ClientSchema } from './client-schema.js';
import type { Phase } from './phase-machine.js';
import { cardsForTopic, suggestedModelForTopic } from './topic-map.js';

/** The result of one selection round. */
export interface TheorySelection {
  /** Conversation moves to apply this turn, in priority order. */
  moves: string[];
  /** The age-band communication card, when the age is known. */
  languageCard?: TheoryCard;
  /** The card of the current dominant treatment mode. */
  modeCard?: TheoryCard;
  /** Ids of the ethics hard constraints (resident index rows). */
  ethicalIds: string[];
  /** Ids of the cards injected as full text this turn. */
  theoryIds: string[];
  /** Ids of the resident index rows (always loaded, no full text). */
  residentIds: string[];
  /** Risk flag matches of this turn. */
  riskMatches: RiskFlagMatch[];
  /** The phase the selection was made for. */
  phase: Phase;
}

/** Maximum number of cards injected as full text per turn. */
export const MAX_INJECTED_CARDS = 3;

/** Meta-theory lenses that stay resident (index rows only). */
export const META_THEORY_LENSES = ['et-strengths', 'et-ecological'] as const;

/**
 * Default dominant mode per phase, used when the schema does not name one.
 * A coarse M2 mapping — M3 refines it against proc-flow.
 */
export const PHASE_MODE_DEFAULTS: Record<Phase, string> = {
  intake: 'cw-task-centered',
  assessment: 'cw-psychosocial',
  planning: 'cw-task-centered',
  intervention: 'cw-humanistic',
  evaluation: 'cw-psychosocial',
  closure: 'cw-task-centered',
};

/** The index shared by the selector. */
export class TheorySelector {
  constructor(readonly index: KnowledgeIndex = buildIndex()) {}

  /** The ethics hard constraints that are always resident. */
  ethicalIds(): string[] {
    return this.index
      .getByCategory('05-ethics')
      .map((card) => card.id)
      .sort();
  }

  /**
   * Select the theory configuration for one turn.
   *
   * `turn.topic` is the topic label assigned by the understanding layer; it
   * drives the feature-matching path through the topic map.
   */
  select(
    schema: ClientSchema,
    turn: { text: string; topic?: string; riskLevel?: 'none' | 'watch' | 'crisis' },
    phase: Phase,
    options: { riskMatches?: RiskFlagMatch[] } = {},
  ): TheorySelection {
    const ethicalIds = this.ethicalIds();
    const riskMatches = options.riskMatches ?? this.index.scanRiskFlags(turn.text ?? '');

    const moves: string[] = [];
    const injected: TheoryCard[] = [];
    const residentIds: string[] = [...ethicalIds, ...META_THEORY_LENSES];

    // Path 1 (risk flags) — highest priority after the hard constraints.
    const riskCard = riskMatches.length > 0 ? this.index.getById(riskMatches[0]?.cardId ?? '') : undefined;
    if (riskCard) {
      injected.push(riskCard);
      moves.push(...(riskCard['conversation-moves'] ?? []));
    }

    // A client crisis forces the crisis model in, even when no knowledge
    // card's risk flag matched the wording.
    if (turn.riskLevel === 'crisis' && !injected.some((card) => card.id === 'cw-crisis')) {
      const crisisCard = this.index.getById('cw-crisis');
      if (crisisCard) {
        injected.push(crisisCard);
        moves.push(...(crisisCard['conversation-moves'] ?? []));
      }
    }

    // Path 2 (current mode) — the schema wins over the topic suggestion.
    const modeId = this.resolveModeId(schema, phase, turn.topic);
    const modeCard = modeId ? this.index.getById(modeId) : undefined;
    if (modeCard && !injected.some((card) => card.id === modeCard.id)) {
      injected.push(modeCard);
      moves.push(...(modeCard['conversation-moves'] ?? []));
    }

    // Path 3 (feature match, age band first) — the language card.
    const languageCard = this.resolveLanguageCard(schema);
    if (languageCard && !injected.some((card) => card.id === languageCard.id)) {
      injected.push(languageCard);
      moves.push(...(languageCard['how-to-talk'] ?? []));
    }

    // Path 4 (feature match by topic) and path 5 (meta lens) fill the
    // remaining slots. The topic lookup is a configuration table.
    const featureCard = this.matchByTopic(turn.topic);
    if (featureCard && !injected.some((card) => card.id === featureCard.id)) {
      injected.push(featureCard);
      moves.push(...(featureCard['conversation-moves'] ?? []));
    } else if (injected.length < MAX_INJECTED_CARDS) {
      const lens = META_THEORY_LENSES.map((id) => this.index.getById(id)).find(
        (card) => card && !injected.some((entry) => entry.id === card.id),
      );
      if (lens) {
        injected.push(lens);
        moves.push(...(lens['conversation-moves'] ?? []));
      }
    }

    const limited = injected.slice(0, MAX_INJECTED_CARDS);

    return {
      moves,
      ...(limited.find((card) => card.category === '07-age-communication')
        ? { languageCard: limited.find((card) => card.category === '07-age-communication') }
        : {}),
      ...(limited.find((card) => card.category === '03-casework-models')
        ? { modeCard: limited.find((card) => card.category === '03-casework-models') }
        : {}),
      ethicalIds,
      theoryIds: limited.map((card) => card.id),
      residentIds,
      riskMatches,
      phase,
    };
  }

  /**
   * The id of the dominant mode.
   *
   * Priority: the schema (a recorded fact) > the topic suggestion > the
   * coarse phase default.
   */
  resolveModeId(schema: ClientSchema, phase: Phase, topic?: string): string | undefined {
    const fromSchema = schema.getValue('case-record.current-mode');
    if (typeof fromSchema === 'string' && this.index.getById(fromSchema)) {
      return fromSchema;
    }
    const suggested = suggestedModelForTopic(topic);
    if (suggested && this.index.getById(suggested)) {
      return suggested;
    }
    const fallback = PHASE_MODE_DEFAULTS[phase];
    return this.index.getById(fallback) ? fallback : undefined;
  }

  /** The age-band communication card for the recorded age. */
  resolveLanguageCard(schema: ClientSchema): TheoryCard | undefined {
    const age = schema.getValue('demographics.age');
    if (typeof age !== 'number' || !Number.isFinite(age)) return undefined;
    return this.index.matchByBand(age)[0];
  }

  /**
   * Feature matching by topic.
   *
   * M2 matched the trigger phrases of `applicable-when` against the raw
   * dialogue text. That is retired: the understanding layer assigns a topic
   * label, and this method looks the candidate cards up in the topic map.
   *
   * The first existing card of the topic wins; unknown topics fall back to
   * the default topic.
   */
  matchByTopic(topic: string | undefined): TheoryCard | undefined {
    for (const cardId of cardsForTopic(topic)) {
      const card = this.index.getById(cardId);
      if (card) return card;
    }
    return undefined;
  }
}

/** Categories whose cards are always resident as index rows. */
export const RESIDENT_CATEGORIES: readonly Category[] = ['05-ethics'];
