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

export {
  createTopologies,
  TOPOLOGY_IDS,
  type TopologyId,
  type TopologyRegistryOptions,
} from './topology-registry.js';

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
  AVATAR_FALLBACK,
  AVATAR_FALLBACK_NO_ADVICE,
  ADVICE_PATTERNS,
  avatarDisclosure,
  claimsHuman,
  containsAdvice,
  HUMAN_CLAIM_PATTERNS,
  MAX_REGENERATIONS,
  PeerAvatar,
  ScriptedAvatarAdapter,
  type AvatarTurn,
  type PeerAvatarOptions,
} from './topologies/peer-avatar.js';

export {
  ageOf,
  assertPersonaClean,
  avatarSystemPrompt,
  avatarVisiblePaths,
  AVATAR_CONTEXT_PATHS,
  AVATAR_FORBIDDEN_DIMENSIONS,
  AVATAR_ROLE_BOUNDARY,
  buildAvatarPersona,
  DEFAULT_AVATAR_NAME,
  languageCardFor,
  type AvatarPersona,
  type AvatarPersonaOptions,
} from './topologies/avatar-persona.js';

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
