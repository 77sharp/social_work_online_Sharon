/**
 * Public API of the orchestration layer (M3-P1).
 */

export {
  ConsentManager,
  AI_DISCLOSURE,
  EXIT_MECHANISM,
  type ConsentEntry,
  type ConsentManagerOptions,
  type ConsentPurpose,
  type ConsentState,
} from './consent-manager.js';

export {
  CrisisEscalator,
  ESCALATION_MESSAGE,
  type CrisisEscalatorOptions,
  type EscalationRecord,
} from './crisis-escalator.js';

export {
  Orchestrator,
  isPending,
  type OrchestratorOptions,
  type RoutingOutcome,
} from './orchestrator.js';

export { DirectOneOnOne } from './topologies/direct-1on1.js';
export { Middleman, type MiddlemanOptions } from './topologies/middleman.js';

export {
  toReviewView,
  type Participants,
  type PendingReview,
  type Review,
  type ReviewDecision,
  type ReviewView,
  type RoutedMessage,
  type Topology,
} from './topologies/types.js';
