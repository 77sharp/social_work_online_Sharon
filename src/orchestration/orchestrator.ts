/**
 * The orchestrator (M3-P1 → M4).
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
 *
 * M4 — two more topologies join the registry (`family-channel` and
 * `peer-avatar`), and the crisis path now also reaches the topology: the
 * relatives of a family channel are notified, the virtual peer stops
 * acting. 危机面前所有拓扑让路.
 */

import type { CandidateMessage } from '../session/dialogue-generator.js';
import type { RiskSignal, RiskSource } from '../session/understanding/types.js';
import { ConsentManager, type ConsentPurpose } from './consent-manager.js';
import { CrisisEscalator, type EscalationRecord } from './crisis-escalator.js';
import { DirectOneOnOne } from './topologies/direct-1on1.js';
import { FamilyChannel } from './topologies/family-channel.js';
import { Middleman } from './topologies/middleman.js';
import { PeerAvatar } from './topologies/peer-avatar.js';
import {
  TopologyRefusal,
  type PendingReview,
  type RoutedMessage,
  type Topology,
} from './topologies/types.js';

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
  /**
   * M4: what the topology did in the crisis path — the family notice of the
   * family channel, for instance.
   */
  topologyNotice?: unknown;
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
  /**
   * M4: whether the client is a minor. The family channel needs two
   * consents for a minor (eth-minors) — the guardian's and the client's own.
   */
  minor?: boolean;
}

/** The orchestration layer. */
export class Orchestrator {
  readonly clientId: string;
  readonly consent: ConsentManager;
  readonly escalator: CrisisEscalator;
  readonly topologies: Map<string, Topology>;
  /** M4: whether the client is a minor. */
  readonly minor: boolean;

  constructor(options: OrchestratorOptions) {
    this.clientId = options.clientId;
    this.consent = options.consent ?? new ConsentManager();
    this.escalator = options.escalator ?? new CrisisEscalator();
    this.minor = options.minor ?? false;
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
   * record is returned, whatever the topology is. The topology is told about
   * the crisis as well — the family channel notifies the relatives, the
   * virtual peer stops acting.
   */
  route(
    topologyId: string,
    message: CandidateMessage,
    signals: readonly RiskSignal[] = [],
    matchedBy?: RiskSource,
  ): RoutingOutcome {
    const topology = this.topologies.get(topologyId);

    // 1) the crisis path — it is checked before everything else, and it
    //    does not depend on the topology.
    const escalation = this.escalator.handle({
      client: this.clientId,
      signals,
      ...(matchedBy ? { matchedBy } : {}),
    });
    if (escalation) {
      const notice = topology?.onCrisis?.(escalation);
      return {
        escalation,
        blocked: '检测到危机信号，正常路由已中断，已升级人类社工',
        ...(notice !== undefined ? { topologyNotice: notice } : {}),
      };
    }

    // 2) the consent gate.
    const gate = this.consentGate(topologyId);
    if (!gate.ok) {
      return { blocked: gate.reason };
    }

    // 3) the topology.
    if (!topology) {
      return { blocked: `未知拓扑：${topologyId}` };
    }

    try {
      const result = topology.route(message);
      if (isPending(result)) {
        return { pending: result };
      }
      topology.preSend?.(result);
      return { routed: result };
    } catch (error) {
      // A topology may refuse to deliver a message (M4: the disclosure
      // whitelist). The refusal is a block — the message is not delivered.
      if (error instanceof TopologyRefusal) {
        return { blocked: `消息被拦截，未送达：${error.message}` };
      }
      throw error;
    }
  }

  /**
   * The consent gate of a topology.
   *
   * M4: the family channel of a minor needs the guardian's consent *and*
   * the client's own consent — one of the two is not enough.
   */
  private consentGate(topologyId: string): { ok: boolean; reason: string } {
    if (topologyId === 'family-channel') {
      const gate = this.consent.consentedToFamilyChannel(this.clientId, {
        minor: this.minor,
      });
      if (!gate.ok) {
        return {
          ok: false,
          reason: `缺少「family-channel」所需的知情同意记录（${gate.missing.join('、')}），路由已中断`,
        };
      }
      return { ok: true, reason: '' };
    }
    if (!this.consent.consentedToTopology(this.clientId, topologyId)) {
      return {
        ok: false,
        reason: `缺少「${topologyId}」所需的知情同意记录，路由已中断`,
      };
    }
    return { ok: true, reason: '' };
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

export { DirectOneOnOne, FamilyChannel, Middleman, PeerAvatar };
