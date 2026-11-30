/**
 * Mock extractor (M3-P0) — the deterministic stand-in for the LLM path.
 *
 * The mock returns pre-recorded `Extraction` objects so that tests and the
 * offline demo run without a model and without a network. It behaves like the
 * real extractor in every respect that matters for the layer's contracts:
 *
 *  - it produces `Extraction` objects with the same shape;
 *  - it goes through the same validation (evidence grounding included);
 *  - it can be made to fail, so the degradation path is testable.
 *
 * What it is NOT: a second production understanding path. The production path
 * is `LlmExtractor`; this one exists so the offline demo and the unit tests
 * can exercise the wiring.
 */

import { validateExtraction, type ExtractionTransport } from './llm-extractor.js';
import type {
  Extraction,
  ExtractionEvent,
  ExtractionInput,
  ExtractionOutcome,
  Extractor,
} from './types.js';

/** One pre-recorded answer. */
export interface MockExtraction {
  /** A substring that must appear in the analysed dialogue. */
  match: string;
  /** The extraction to return when the marker matches. */
  extraction: Extraction;
}

/** Options of the mock extractor. */
export interface MockExtractorOptions {
  /** The pre-recorded answers, tried in order. */
  records?: readonly MockExtraction[];
  /** Force the extractor to report itself as unavailable. */
  unavailable?: boolean;
  /** Force every call to fail with this error message. */
  failWith?: string;
  /** Simulate a timeout by never settling before the caller's deadline. */
  hang?: boolean;
}

/**
 * The deterministic mock extractor.
 */
export class MockExtractor implements Extractor {
  readonly name = 'mock-extractor';

  private readonly records: readonly MockExtraction[];
  private readonly unavailable: boolean;
  private readonly failWith: string | undefined;
  private readonly hang: boolean;

  /** How often `extract` was called — asserted by the tests. */
  callCount = 0;

  constructor(options: MockExtractorOptions = {}) {
    this.records = options.records ?? [];
    this.unavailable = options.unavailable ?? false;
    this.failWith = options.failWith;
    this.hang = options.hang ?? false;
  }

  isAvailable(): boolean {
    return !this.unavailable && !this.failWith && !this.hang;
  }

  async extract(input: ExtractionInput): Promise<ExtractionOutcome> {
    this.callCount += 1;
    const events: ExtractionEvent[] = [];
    const record = (type: ExtractionEvent['type'], detail: string): void => {
      events.push({ type, at: new Date().toISOString(), detail });
    };

    if (this.hang) {
      // Never settles — the caller's timeout turns this into a degradation.
      await new Promise<void>(() => {});
    }
    if (this.failWith) {
      record('llm_unavailable', this.failWith);
      return { extraction: null, failed: false, degraded: true, events };
    }
    if (this.unavailable) {
      record('llm_unavailable', 'MockExtractor 被置为不可用，已降级为哨兵单路');
      return { extraction: null, failed: false, degraded: true, events };
    }

    const turns = input.turns;
    const wholeText = turns.map((turn) => turn.text).join('\n');
    // The current turn is the last utterance of any participant (client,
    // family member or virtual peer). A record is matched against it first,
    // so a pre-recorded answer of an earlier turn is not replayed for a
    // later one.
    const lastText =
      [...turns].reverse().find((turn) => turn.role !== 'worker')?.text ?? '';

    // The longest matching marker wins among equally strong candidates: a
    // specific record must not be shadowed by a shorter, more general one.
    let hit: MockExtraction | undefined;
    let strong = false;
    for (const record of this.records) {
      const isEmpty = record.match.length === 0;
      const matchesCurrent = isEmpty || lastText.includes(record.match);
      const matchesAnywhere = isEmpty || wholeText.includes(record.match);
      if (!matchesAnywhere) continue;
      const candidateIsStrong = matchesCurrent;
      if (
        !hit ||
        (candidateIsStrong && !strong) ||
        (candidateIsStrong === strong && record.match.length > hit.match.length)
      ) {
        hit = record;
        strong = candidateIsStrong;
      }
    }

    if (!hit) {
      // No pre-recorded answer: behave like a model that read nothing.
      return {
        extraction: { patches: [], risk: null, topic: '其他' },
        failed: false,
        degraded: false,
        events,
      };
    }

    // The mock goes through the same validation as the real path, so a
    // badly recorded answer is caught here as well.
    const validated = validateExtraction(hit.extraction, input.turns, record);
    if (!validated.ok) {
      record('extraction_failed', `预录答案不合法：${validated.reason}`);
      return { extraction: null, failed: true, degraded: true, events };
    }
    return { extraction: validated.extraction, failed: false, degraded: false, events };
  }
}

/**
 * A transport that replays a fixed answer.
 *
 * Useful to test the `LlmExtractor` itself (validation, timeout, degradation)
 * without a model.
 */
export class MockTransport implements ExtractionTransport {
  /** How often `call` was invoked. */
  callCount = 0;

  constructor(
    private readonly answer: string | (() => string | Promise<string>),
    private readonly available = true,
  ) {}

  isAvailable(): boolean {
    return this.available;
  }

  async call(): Promise<string> {
    this.callCount += 1;
    return typeof this.answer === 'function' ? await this.answer() : this.answer;
  }
}
