/**
 * The direct 1-on-1 topology (M3-P1).
 *
 * The M2 behaviour: the candidate message reaches the client directly.
 * It is the reference topology the other ones are compared against.
 */

import type { CandidateMessage } from '../../session/dialogue-generator.js';
import type { Participants, RoutedMessage, Topology } from './types.js';

/** The 1-on-1 topology. */
export class DirectOneOnOne implements Topology {
  readonly id = 'direct-1on1';

  readonly participants: Participants = {
    client: '案主',
    worker: '社工',
  };

  /** Deliver the message straight away. */
  route(message: CandidateMessage): RoutedMessage {
    return {
      message,
      topologyId: this.id,
      trail: [`[${this.id}] 候选消息直接送达案主`],
    };
  }
}
