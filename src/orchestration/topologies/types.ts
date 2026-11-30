/**
 * Topology registry (M3-P1).
 *
 * A topology describes *who* takes part in a session and *how* a candidate
 * message reaches the client. Two are implemented in M3:
 *
 *   direct-1on1 — the M2 behaviour: the candidate goes straight to the client.
 *   middleman   — the candidate goes through the social worker first: it is
 *                 queued for review, the worker may approve, modify or
 *                 reject it, and only then is it delivered.
 *
 * `family-channel` and `peer-avatar` are M4 and are not implemented here.
 *
 * RED LINE 3 — a modified message goes back through the risk detection.
 *   When the social worker edits a message, the edited text is re-checked by
 *   the dual insurance before it is delivered. A slip of the hand is not an
 *   exemption: the worker is not the last line of defence against a risk
 *   expression, and an edit may accidentally introduce one.
 */

import type { CandidateMessage } from '../../session/dialogue-generator.js';
import type { RiskSignal } from '../../session/understanding/types.js';

/** The participants of a topology. */
export interface Participants {
  /** The client (案主). */
  client: string;
  /** The social worker (社工). */
  worker: string;
  /** Any further participant, e.g. a family member. */
  others?: string[];
}

/** The decision a social worker takes on a queued message. */
export type ReviewDecision = 'approve' | 'modify' | 'reject';

/** One review decision. */
export interface Review {
  decision: ReviewDecision;
  /** The worker's note — kept in the audit trail. */
  note?: string;
  /** The edited text, required when the decision is `modify`. */
  content?: string;
}

/** A message on its way to the client. */
export interface RoutedMessage {
  /** The message to deliver. */
  message: CandidateMessage;
  /** The topology that routed it. */
  topologyId: string;
  /** The audit trail of the routing. */
  trail: string[];
  /** The risk signals found in the final text, if it was re-checked. */
  riskSignals?: RiskSignal[];
}

/** The uniform interface of every topology. */
export interface Topology {
  /** The topology id, e.g. `direct-1on1`. */
  readonly id: string;
  /** Who takes part in the session. */
  readonly participants: Participants;
  /**
   * Route a candidate message.
   *
   * `direct-1on1` delivers immediately; `middleman` puts the message into
   * the review queue and returns without delivering it.
   */
  route(message: CandidateMessage): RoutedMessage | PendingReview;
  /**
   * The hook that runs right before the delivery. It is the place where a
   * topology may check the final text once more.
   */
  preSend?(message: RoutedMessage): void;
}

/** A message waiting for the social worker. */
export interface PendingReview {
  /** The topology that queued it. */
  topologyId: string;
  /** The candidate under review. */
  message: CandidateMessage;
  /** The trace shown to the reviewer together with the message. */
  reviewView: ReviewView;
}

/** What the reviewer sees next to the message. */
export interface ReviewView {
  /** The message text. */
  content: string;
  /** The trace fields shown to the reviewer. */
  trace: {
    theoryIds: string[];
    moves: string[];
    phase: string;
    schemaField: string[];
    risks: RiskSignal[];
    degraded: boolean;
    topic: string;
  };
  /** The participants of the topology. */
  participants: Participants;
}

/** Build the review view of a candidate. */
export function toReviewView(message: CandidateMessage): ReviewView {
  const trace = message.meta.trace;
  return {
    content: message.content,
    trace: {
      theoryIds: trace.theoryIds ?? [],
      moves: trace.moves ?? [],
      phase: trace.phase,
      schemaField: trace.schemaField ?? [],
      risks: trace.risks ?? [],
      degraded: trace.degraded ?? false,
      topic: trace.topic ?? '',
    },
    participants: { client: '案主', worker: '社工' },
  };
}
