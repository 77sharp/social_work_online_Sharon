/**
 * Public API of the understanding layer (M3-P0).
 */

export {
  SENTINEL_TERMS,
  scanSentinel,
  sentencesWithTerms,
  splitSentences,
} from './sentinel.js';

export {
  EXTRACTION_TIMEOUT_MS,
  arbitrateRisk,
  type DualRiskInput,
  type RiskVerdict,
} from './dual-risk.js';

export {
  CONFIDENCE_THRESHOLD,
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_SYSTEM_PROMPT,
  EXTRACTION_WINDOW,
  ENV_API_KEY,
  ENV_BASE_URL,
  ENV_MODEL,
  ExtractionTimeoutError,
  LlmExtractor,
  OpenAICompatTransport,
  RISK_GRADING_PROMPT,
  isGrounded,
  parseJsonObject,
  validateExtraction,
  type ExtractionTransport,
  type LlmExtractorOptions,
  type ValidationResult,
} from './llm-extractor.js';

export {
  MockExtractor,
  MockTransport,
  type MockExtraction,
  type MockExtractorOptions,
} from './mock-extractor.js';

export type {
  Extraction,
  ExtractionEvent,
  ExtractionEventType,
  ExtractionInput,
  ExtractionOutcome,
  ExtractionPatch,
  Extractor,
  RiskJudgement,
  RiskLevel,
  RiskSignal,
  RiskSource,
  SpeakerRole,
  Utterance,
} from './types.js';
