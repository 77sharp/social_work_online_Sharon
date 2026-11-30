/**
 * The middleman topology (M3-P1).
 *
 * The candidate message does not reach the client directly: it goes into a
 * review queue, the social worker sees it together with its trace, and
 * decides to approve, modify or reject it. Only an approved (or modified)
 * message is delivered.
 *
 * RED LINE 3 — a modified message goes back through the risk detection.
 *   The worker may edit the text; the edited text is re-checked by the dual
 *   insurance before delivery. Two reasons:
 *     1. an edit can accidentally introduce a risk expression (for instance
 *        a worker quoting the client's own words back at them);
 *     2. an edit could otherwise be used to slip past a constraint.
 *   A worker's slip is not an exemption — the worker is not the last line
 *   of defence against a risk expression.
 *
 * RED LINE — the consent gate. The topology refuses to start when the client
 *   has not consented to the middleman arrangement (eth-informed-consent:
 *   「中间人模式：案主有权知道哪些话经社工审改」).
 */

import type { CandidateMessage } from '../../session/dialogue-generator.js';
import { arbitrateRisk, type Extractor } from '../../session/understanding/index.js';
import type { RiskJudgement, RiskSignal } from '../../session/understanding/types.js';
import type {
  Participants,
  PendingReview,
  Review,
  RoutedMessage,
  Topology,
} from './types.js';
import { toReviewView } from './types.js';

/** Options of the middleman topology. */
export interface MiddlemanOptions {
  /**
   * The extractor used for the re-check of an edited message. When it is
   * not given, the re-check uses the sentinel alone — the dual insurance
   * then still applies, it simply has one detector instead of two.
   */
  extractor?: Extractor;
  /**
   * Whether the client has consented to the middleman arrangement.
   * Without the consent the topology refuses to start.
   */
  consented?: boolean;
  /**
   * M4: a dynamic consent source. When it is given, the topology checks
   * the consent at *every* routing — a withdrawn consent stops the
   * topology immediately, not only at the moment it was built.
   */
  consent?: { verify(clientId: string, purpose: 'worker-review'): boolean };
  /** The client the dynamic consent belongs to. */
  clientId?: string;
}

/** The middleman topology. */
export class Middleman implements Topology {
  readonly id = 'middleman';

  readonly participants: Participants = {
    client: '案主',
    worker: '社工（审核人）',
  };

  /** The messages waiting for the social worker. */
  readonly queue: PendingReview[] = [];

  private readonly extractor: Extractor | undefined;
  private readonly consented: boolean;
  private readonly consent: MiddlemanOptions['consent'];
  private readonly clientId: string | undefined;

  constructor(options: MiddlemanOptions = {}) {
    this.extractor = options.extractor;
    this.consented = options.consented ?? false;
    this.consent = options.consent;
    this.clientId = options.clientId;
  }

  /**
   * Queue the candidate for review. Nothing is delivered yet.
   *
   * Throws when the client has not consented to this topology — the
   * consent gate of eth-informed-consent.
   */
  route(message: CandidateMessage): PendingReview {
    if (!this.hasConsent()) {
      throw new Error(
        '中间人模式未启动：缺少案主对「社工审改」的知情同意记录（eth-informed-consent）',
      );
    }
    const pending: PendingReview = {
      topologyId: this.id,
      message,
      reviewView: toReviewView(message),
    };
    this.queue.push(pending);
    return pending;
  }

  /**
   * Whether the middleman may run.
   *
   * With a dynamic consent source the check happens on every routing, so a
   * withdrawn consent stops the topology at once.
   */
  private hasConsent(): boolean {
    if (this.consent && this.clientId) {
      return this.consent.verify(this.clientId, 'worker-review');
    }
    return this.consented;
  }

  /**
   * The worker's decision on a queued message.
   *
   * - `approve` — the message is delivered unchanged.
   * - `modify`  — the edited text is re-checked by the dual insurance and
   *               only then delivered.
   * - `reject`  — nothing is delivered.
   */
  async review(pending: PendingReview, decision: Review): Promise<RoutedMessage | undefined> {
    if (decision.decision === 'reject') {
      return undefined;
    }

    if (decision.decision === 'approve') {
      return {
        message: pending.message,
        topologyId: this.id,
        trail: [
          `[${this.id}] 候选消息进入审核队列`,
          `[${this.id}] 社工通过，消息送达案主`,
        ],
      };
    }

    // modify — the edited text goes back through the risk detection.
    const content = decision.content ?? '';
    const signals = await this.recheck(content);
    const edited: CandidateMessage = {
      ...pending.message,
      content,
      meta: {
        ...pending.message.meta,
        trace: {
          ...pending.message.meta.trace,
          risks: signals.length > 0 ? signals : pending.message.meta.trace.risks,
        },
      },
    };
    const trail = [
      `[${this.id}] 候选消息进入审核队列`,
      `[${this.id}] 社工修改后重新过双保险风险检测`,
      ...(signals.length > 0
        ? [
            `[${this.id}] 重检命中风险（${signals[0]?.matchedTerms.join('、')}），拦截送达`,
          ]
        : [`[${this.id}] 重检未命中风险，消息送达案主`]),
    ];
    return {
      message: edited,
      topologyId: this.id,
      trail,
      riskSignals: signals,
    };
  }

  /**
   * Re-check an edited text with the dual insurance.
   *
   * The same arbitration as in the session layer: a crisis comes from the
   * LLM path or from the sentinel, never from one detector alone.
   */
  private async recheck(content: string): Promise<RiskSignal[]> {
    if (!content || content.trim().length === 0) return [];
    const turns = [{ role: 'client' as const, text: content }];

    let llmRisk: RiskJudgement | null = null;
    let degraded = false;
    if (this.extractor) {
      const outcome = await this.extractor.extract({ turns, schemaSummary: '' });
      llmRisk = outcome.extraction?.risk ?? null;
      degraded = outcome.degraded;
    }

    const verdict = arbitrateRisk({ turns, llmRisk, degraded });
    return verdict.signals;
  }
}
