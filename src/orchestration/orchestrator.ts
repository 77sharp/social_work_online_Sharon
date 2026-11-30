/**
 * The orchestrator (M3-P1).
 *
 * It ties the three parts of the orchestration layer together:
 *
 *   topology  — who takes part and how a message is routed
 *   escalator — the crisis path that cannot be switched off
 *   consent   — the gate that decides whether a topology may run at all
 *
 * The order of a turn:
 *   1. the session layer produces a candidate message with its risk signals;
 *   2. the escalator looks at the signals — a crisis interrupts the routing
 *      and goes to the human worker;
 *   3. the consent manager verifies that the topology may run;
 *   4. the topology routes the message.
 */

import type { CandidateMessage } from '../session/dialogue-generator.js';
import type { RiskSignal, RiskSource } from '../session/understanding/types.js';
import { ConsentManager, type ConsentPurpose } from './consent-manager.js';
import { CrisisEscalator, type EscalationRecord } from './crisis-escalator.js';
import { DirectOneOnOne } from './topologies/direct-1on1.js';
import { Middleman } from './topologies/middleman.js';
import type { PendingReview, RoutedMessage, Topology } from './topologies/types.js';

/** The outcome of routing one candidate. */
export interface RoutingOutcome {
  /** The routed message, when it was delivered. */
  routed?: RoutedMessage;
  /** The queued message, when the topology needs a review first. */
  pending?: PendingReview;
  /** The escalation record, when the turn was escalated. */
  escalation?: EscalationRecord;
  /** The reason nothing was routed, when applicable. */
  blocked?: string;
}

/** Options of the orchestrator. */
export interface OrchestratorOptions {
  /** The client the orchestrator serves. */
  clientId: string;
  /** The consent manager. */
  consent?: ConsentManager;
  /** The crisis escalator. */
  escalator?: CrisisEscalator;
  /** The topologies this orchestrator may use. */
  topologies?: Topology[];
}

/** The orchestration layer. */
export class Orchestrator {
  readonly clientId: string;
  readonly consent: ConsentManager;
  readonly escalator: CrisisEscalator;
  readonly topologies: Map<string, Topology>;

  constructor(options: OrchestratorOptions) {
    this.clientId = options.clientId;
    this.consent = options.consent ?? new ConsentManager();
    this.escalator = options.escalator ?? new CrisisEscalator();
    this.topologies = new Map(
      (options.topologies ?? [new DirectOneOnOne()]).map((topology) => [
        topology.id,
        topology,
      ]),
    );
  }

  /** Register a topology. */
  register(topology: Topology): void {
    this.topologies.set(topology.id, topology);
  }

  /** The topology of an id. */
  topology(id: string): Topology | undefined {
    return this.topologies.get(id);
  }

  /**
   * Route one candidate message.
   *
   * A crisis always wins: the routing is interrupted and the escalation
   * record is returned, whatever the topology is.
   */
  route(
    topologyId: string,
    message: CandidateMessage,
    signals: readonly RiskSignal[] = [],
    matchedBy?: RiskSource,
  ): RoutingOutcome {
    // 1) the crisis path — it is checked before everything else, and it
    //    does not depend on the topology.
    const escalation = this.escalator.handle({
      client: this.clientId,
      signals,
      ...(matchedBy ? { matchedBy } : {}),
    });
    if (escalation) {
      return {
        escalation,
        blocked: '检测到危机信号，正常路由已中断，已升级人类社工',
      };
    }

    // 2) the consent gate.
    if (!this.consent.consentedToTopology(this.clientId, topologyId)) {
      return {
        blocked: `缺少「${topologyId}」所需的知情同意记录，路由已中断`,
      };
    }

    // 3) the topology.
    const topology = this.topologies.get(topologyId);
    if (!topology) {
      return { blocked: `未知拓扑：${topologyId}` };
    }

    const result = topology.route(message);
    if (isPending(result)) {
      return { pending: result };
    }
    topology.preSend?.(result);
    return { routed: result };
  }

  /**
   * Grant a consent.
   *
   * A convenience wrapper around the consent manager, so the orchestrator
   * stays the single entry point of the session.
   */
  grant(purpose: ConsentPurpose, scope: string): void {
    this.consent.grant(this.clientId, purpose, scope);
  }
}

/** Whether a routing result is a queued message rather than a delivery. */
export function isPending(
  result: RoutedMessage | PendingReview,
): result is PendingReview {
  return 'reviewView' in result;
}

export { DirectOneOnOne, Middleman };
