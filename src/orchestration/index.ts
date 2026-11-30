/**
 * Public API of the orchestration layer (M3-P1 → M4).
 */

export {
  ConsentManager,
  AI_DISCLOSURE,
  EXIT_MECHANISM,
  type ConsentEntry,
  type ConsentManagerOptions,
  type ConsentPurpose,
  type ConsentState,
  type ConsentSubject,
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
  DisclosureBlockedError,
  FAMILY_CRISIS_NOTICE,
  FamilyChannel,
  type FamilyChannelOptions,
  type FamilyCrisisNotice,
  type FamilyMessage,
} from './topologies/family-channel.js';

export {
  buildFamilyBriefing,
  collectForbiddenValues,
  containsValue,
  familyVisiblePaths,
  parseDisclosureScope,
  screenFamilyMessage,
  tierOf,
  VISIBILITY_MATRIX,
  type Audience,
  type FamilyBriefing,
  type ScreenResult,
  type ScreenViolation,
  type Tier,
} from './topologies/visibility.js';

export {
  toReviewView,
  TopologyRefusal,
  type Participants,
  type PendingReview,
  type Review,
  type ReviewDecision,
  type ReviewView,
  type RoutedMessage,
  type Topology,
} from './topologies/types.js';
