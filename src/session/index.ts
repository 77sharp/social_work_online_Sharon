/**
 * Public API of the session layer (M2 → M3-P0).
 */

export {
  ClientSchema,
  FIELD_DEFINITIONS,
  INFERRED_CONFIDENCE_CEILING,
  SchemaViolationError,
  ensureDir,
  schemaFilePath,
  type Confidentiality,
  type Dimension,
  type FieldDefinition,
  type FieldKind,
  type FieldPatch,
  type FieldSource,
  type FieldStatus,
  type FieldValue,
  type SerializedSchema,
} from './client-schema.js';

export {
  applyPatches,
  summarizeSchema,
  toSchemaPatches,
  update,
  updateTurn,
  type DialogueTurn,
  type RiskSignal,
  type SchemaPatch,
  type UpdateOptions,
  type UpdateResult,
} from './schema-updater.js';

export {
  META_THEORY_LENSES,
  MAX_INJECTED_CARDS,
  PHASE_MODE_DEFAULTS,
  RESIDENT_CATEGORIES,
  TheorySelector,
  type TheorySelection,
} from './theory-selector.js';

export {
  DEFAULT_TOPIC_ID,
  TOPIC_MAP,
  cardsForTopic,
  findTopic,
  suggestedModelForTopic,
  type TopicDefinition,
} from './topic-map.js';

export {
  CRISIS_CLEAN_TURNS_REQUIRED,
  PHASE_ORDER,
  PhaseMachine,
  PhaseTransitionError,
  type Phase,
  type PhaseTickInput,
  type PhaseTransition,
} from './phase-machine.js';

export {
  ENV_API_KEY,
  ENV_BASE_URL,
  ENV_MODEL,
  OpenAICompatAdapter,
  toApiResponseFormat,
  type LlmAdapter,
  type LlmInput,
  type LlmResult,
  type LlmTurn,
  type OpenAICompatOptions,
  type ResponseFormat,
} from './llm-adapter.js';

export { MockAdapter, extractKeywords } from './mock-adapter.js';

export {
  CRISIS_RESPONSE_TEMPLATE,
  DialogueGenerator,
  buildSystemPrompt,
  type CandidateMessage,
  type GenerateOptions,
} from './dialogue-generator.js';

export * from './understanding/index.js';
