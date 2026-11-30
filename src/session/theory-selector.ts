/**
 * Theory selector (M2).
 *
 * Implements the five retrieval paths of docs/indexing.md and their priority
 * arbitration:
 *
 *   hard-constraint (05) > risk-flag match > current mode > feature match
 *   (incl. age band) > meta-theory lens
 *
 * At most three cards are injected as full text per turn; the ethics cards
 * stay resident as index rows and only contribute their risk flags.
 */

import { buildIndex, type KnowledgeIndex } from '../knowledge-index.js';
import type { Category, RiskFlagMatch, TheoryCard } from '../types.js';
import type { ClientSchema } from './client-schema.js';
import type { Phase } from './phase-machine.js';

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
   */
  select(
    schema: ClientSchema,
    turn: { text: string },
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

    // Path 2 (current mode) — the schema wins over the phase default.
    const modeId = this.resolveModeId(schema, phase);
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

    // Path 4 (feature match) and path 5 (meta lens) fill the remaining slots.
    const featureCard = this.matchApplicableWhen(turn.text ?? '');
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

  /** The id of the dominant mode: schema first, phase default second. */
  resolveModeId(schema: ClientSchema, phase: Phase): string | undefined {
    const fromSchema = schema.getValue('case-record.current-mode');
    if (typeof fromSchema === 'string' && this.index.getById(fromSchema)) {
      return fromSchema;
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
   * Feature matching on `applicable-when`: the card whose trigger phrases
   * appear in the turn text.
   */
  matchApplicableWhen(text: string): TheoryCard | undefined {
    if (!text || text.trim().length === 0) return undefined;
    const lower = text.toLowerCase();
    let best: { card: TheoryCard; hits: number } | undefined;
    for (const card of this.index.all().map((entry) => entry.card)) {
      if (card.category === '05-ethics' || card.category === '07-age-communication') continue;
      let hits = 0;
      for (const trigger of card['applicable-when'] ?? []) {
        const keywords = triggerKeywords(trigger);
        if (keywords.some((keyword) => lower.includes(keyword))) hits += 1;
      }
      if (hits > 0 && (!best || hits > best.hits)) best = { card, hits };
    }
    return best?.card;
  }
}

/** Extract comparable keywords from an `applicable-when` trigger phrase. */
export function triggerKeywords(trigger: string): string[] {
  return trigger
    .split(/[：:，,、（）()／/\s]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

/** Categories whose cards are always resident as index rows. */
export const RESIDENT_CATEGORIES: readonly Category[] = ['05-ethics'];
