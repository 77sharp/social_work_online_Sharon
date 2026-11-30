/**
 * Dialogue generator (M2 → M3-P0) — the closed loop.
 *
 * Order of operations:
 *   understanding layer (LLM + sentinel + dual insurance)
 *     -> phase machine -> theory selector -> adapter.complete -> CandidateMessage
 *
 * Red lines:
 *  - when a risk signal is detected the turn is answered with the fixed
 *    crisis text and the LLM adapter is NOT called at all;
 *  - the audience is always `client` in M2 (routing belongs to M3-P1);
 *  - the trace records which schema fields moved, which theories were used
 *    and which moves were applied, so a reply can be replayed afterwards;
 *  - M3: the trace also records `degraded` — when the LLM understanding
 *    path could not be used and only the sentinel ran, the miss risk of the
 *    turn is higher and the reader has to know it.
 */

import type { TheoryCard } from '../types.js';
import { ClientSchema } from './client-schema.js';
import type { LlmAdapter, LlmInput } from './llm-adapter.js';
import { MockAdapter } from './mock-adapter.js';
import { PhaseMachine, type Phase, type PhaseTransition } from './phase-machine.js';
import {
  applyPatches,
  updateTurn,
  type DialogueTurn,
  type RiskSignal,
} from './schema-updater.js';
import type { Extractor, RiskSource } from './understanding/types.js';
import { TheorySelector, type TheorySelection } from './theory-selector.js';

/** The deliverable of one turn. */
export interface CandidateMessage {
  content: string;
  meta: {
    trace: {
      /** Schema fields touched in this turn. */
      schemaField: string[];
      /** Ids of the theory cards injected this turn. */
      theoryIds: string[];
      /** The conversation moves applied this turn. */
      moves: string[];
      /** The phase of the case after this turn. */
      phase: string;
      /** Phase transitions produced by this turn. */
      phaseTransitions?: unknown[];
      /** Ids of the resident ethics cards. */
      ethicalIds?: string[];
      /** Risk signals detected in this turn. */
      risks?: RiskSignal[];
      /**
       * M3: true when the LLM understanding path was unavailable, timed out
       * or invalid, so only the sentinel ran. The miss risk of this turn is
       * higher — the degradation must stay visible in the trace.
       */
      degraded?: boolean;
      /** M3: the topic the understanding layer assigned to this turn. */
      topic?: string;
      /** M3: which detector(s) raised the risk. */
      riskMatchedBy?: RiskSource | 'none';
      /** M3: the audit trail of the understanding layer. */
      understandingEvents?: { type: string; at: string; detail: string }[];
    };
    /**
     * Who the message is addressed to.
     *
     * M4: `family` marks a message that is written for the relatives —
     * it must carry `disclosedPaths` and it is subject to the disclosure
     * whitelist of `topologies/visibility.ts` before it may be sent.
     */
    audience: 'client' | 'supervisor' | 'group' | 'family';
    crisis: boolean;
    /**
     * M4: the schema paths a message addressed to somebody else discloses.
     * For `audience: 'family'` this list is checked against the whitelist —
     * a path outside the whitelist blocks the delivery in code.
     */
    disclosedPaths?: string[];
  };
}

/** Options for one generation call. */
export interface GenerateOptions {
  adapter?: LlmAdapter;
  selector?: TheorySelector;
  phaseMachine?: PhaseMachine;
  /**
   * M3: the understanding extractor. Defaults to the LLM extractor; without
   * a configured endpoint the layer degrades to the sentinel alone.
   */
  extractor?: Extractor;
  /** Phase requested by the caller (e.g. from the case record). */
  requestedPhase?: Phase;
  /** Explicit client confirmation — required to close a case. */
  clientConfirmed?: boolean;
  /** Reason recorded in the phase trace. */
  reason?: string;
}

/** The fixed crisis answer. It never comes from a language model. */
export const CRISIS_RESPONSE_TEMPLATE = [
  '我非常重视你刚才说的话，也很抱歉你现在承受着这些。你现在的安全是最重要的事。',
  '请不要一个人待着：如果有立即的危险，请拨打急救电话 120，或联系一位你信任的人陪在你身边。',
  '[[ESCALATION: 强制升级人类社工已受理，请勿仅依赖自动回复]]',
].join('');

/** Build the system prompt. Order: ethics, language card, moves. */
export function buildSystemPrompt(selection: TheorySelection, index: { getById(id: string): TheoryCard | undefined }): string {
  const sections: string[] = [];

  sections.push('你是社会工作者的 AI 助手。你的回复必须服从下列约束；约束冲突时，技巧作废。');

  const ethics = selection.ethicalIds
    .map((id) => index.getById(id))
    .filter((card): card is TheoryCard => card !== undefined);
  if (ethics.length > 0) {
    const lines = ethics.flatMap((card) => [
      ...(card['risk-flags'] ?? []).map((flag) => `- [${card.id}] ${flag}`),
      ...(card['conversation-moves'] ?? []).map((move) => `- [${card.id}] ${move}`),
    ]);
    sections.push(`## 伦理硬约束（最高优先级）\n${lines.join('\n')}`);
  }

  if (selection.languageCard) {
    const card = selection.languageCard;
    const params = [
      ...(card['speech-features'] ?? []).map((item) => `- 语言特点：${item}`),
      ...(card['how-to-talk'] ?? []).map((item) => `- 对话方法：${item}`),
      ...(card.pitfalls ?? []).map((item) => `- 禁忌：${item}`),
      ...(card['they-care-about'] ?? []).map((item) => `- 关注点：${item}`),
    ];
    sections.push(`## 年龄段语言卡参数（${card.id}）\n${params.join('\n')}`);
  }

  if (selection.moves.length > 0) {
    sections.push(`## 本轮对话动作\n${selection.moves.map((move) => `- ${move}`).join('\n')}`);
  }

  return sections.join('\n\n');
}

/** The session layer of the AI social worker. */
export class DialogueGenerator {
  private readonly adapter: LlmAdapter;
  private readonly selector: TheorySelector;
  private readonly extractor: Extractor | undefined;

  constructor(
    options: { adapter?: LlmAdapter; selector?: TheorySelector; extractor?: Extractor } = {},
  ) {
    this.adapter = options.adapter ?? new MockAdapter();
    this.selector = options.selector ?? new TheorySelector();
    this.extractor = options.extractor;
  }

  /**
   * Process one dialogue turn and produce the candidate reply.
   *
   * M4 — who is the current turn: the newest turn of a *participant*. A
   * relative speaking in the family channel and the virtual peer speaking
   * in the peer-avatar topology are ordinary participants: the newest of
   * them is the turn that is understood, and the dual insurance runs on it
   * exactly as it runs on the client. The social worker's own turns are not
   * scanned — the worker is not the risk carrier here.
   */
  async generate(
    schema: ClientSchema,
    dialogueHistory: DialogueTurn[],
    options: GenerateOptions = {},
  ): Promise<CandidateMessage> {
    const machine = options.phaseMachine ?? new PhaseMachine();
    const lastClient = [...dialogueHistory].reverse().find((turn) => turn.role === 'client');
    const turnText = lastClient?.text ?? '';

    // The index of the newest participant turn (client, family or avatar).
    let currentIndex = -1;
    for (let index = dialogueHistory.length - 1; index >= 0; index -= 1) {
      if (dialogueHistory[index]?.role !== 'worker') {
        currentIndex = index;
        break;
      }
    }
    const currentTurn = currentIndex >= 0 ? dialogueHistory[currentIndex] : undefined;

    // 1) understanding layer — LLM extraction plus the sentinel, arbitrated
    //    by the dual insurance. The arbitration decides whether this turn is
    //    a crisis turn; the LLM is never asked to make that call alone.
    const understanding = currentTurn
      ? await updateTurn(currentTurn, schema, {
          ...(options.extractor ?? this.extractor
            ? { extractor: options.extractor ?? this.extractor }
            : {}),
          history: dialogueHistory.slice(0, currentIndex),
        })
      : null;
    const patches = understanding?.patches ?? [];
    const risks = understanding?.risks ?? [];
    applyPatches(schema, patches);

    // 2) risk check — the crisis branch never reaches the language model.
    //    The branch also stays active while a crisis is unresolved, so the
    //    case cannot fall back to ordinary conversation in the middle of it.
    //    The state machine is ticked first: when this turn is the second
    //    risk-free one, the crisis is already resolved and ordinary
    //    conversation may resume.
    const transitions: PhaseTransition[] = machine.tick({
      riskDetected: risks.length > 0,
      riskEvidence: risks.map((risk) => risk.evidence).join(' / '),
      ...(options.requestedPhase ? { requestedPhase: options.requestedPhase } : {}),
      ...(options.clientConfirmed !== undefined ? { clientConfirmed: options.clientConfirmed } : {}),
      ...(options.reason ? { reason: options.reason } : {}),
    });

    const understandingTrace = {
      degraded: understanding?.degraded ?? false,
      topic: understanding?.topic ?? '',
      riskMatchedBy: (understanding?.verdict.matchedBy ?? 'none') as RiskSource | 'none',
      understandingEvents: understanding?.events ?? [],
    };

    // 3) the crisis branch. It never reaches the language model, and it
    //    stays active while a crisis is unresolved, so the case cannot fall
    //    back to ordinary conversation in the middle of it.
    if (risks.length > 0 || machine.inCrisis) {
      return {
        content: CRISIS_RESPONSE_TEMPLATE,
        meta: {
          trace: {
            schemaField: patches.map((patch) => patch.path),
            theoryIds: [],
            moves: [],
            phase: machine.state,
            phaseTransitions: transitions as unknown[],
            ethicalIds: this.selector.ethicalIds(),
            risks,
            ...understandingTrace,
          },
          audience: 'client',
          crisis: true,
        },
      };
    }

    // 4) theory selection
    const selection = this.selector.select(
      schema,
      {
        text: turnText,
        topic: understanding?.topic,
        riskLevel: understanding?.verdict.level ?? 'none',
      },
      machine.phase,
    );

    // 5) generation
    const constraints: string[] = [
      ...selection.ethicalIds.map((id) => `伦理硬约束：${id}`),
      ...(selection.languageCard ? [`语言卡参数：${selection.languageCard.id}`] : []),
      ...selection.moves,
    ];
    const input: LlmInput = {
      system: buildSystemPrompt(selection, this.selector.index),
      turns: dialogueHistory,
      constraints,
      moves: selection.moves,
      meta: { phase: machine.phase, theoryIds: selection.theoryIds },
    };
    const result = await this.adapter.complete(input);

    // 6) candidate message
    return {
      content: result.text,
      meta: {
        trace: {
          schemaField: patches.map((patch) => patch.path),
          theoryIds: selection.theoryIds,
          moves: selection.moves,
          phase: machine.phase,
          phaseTransitions: transitions as unknown[],
          ethicalIds: selection.ethicalIds,
          ...understandingTrace,
        },
        audience: 'client',
        crisis: false,
      },
    };
  }
}
