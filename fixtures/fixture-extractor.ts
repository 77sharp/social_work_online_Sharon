/**
 * Loader for the pre-recorded extractions of the dialogue fixtures (M3-P0).
 *
 * The fixtures carry a `recordedExtractions` map: one `Extraction` per
 * client utterance. The loader turns them into `MockExtractor` records, so
 * the offline demo and the unit tests drive the *real* understanding
 * pipeline (validation, dual insurance, topic routing) without a model.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import {
  MockExtractor,
  type Extraction,
  type MockExtraction,
  type SpeakerRole,
} from '../src/session/understanding/index.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

/** The shape of a fixture file with recorded extractions. */
export interface DialogueFixture {
  caseId: string;
  clientId: string;
  title: string;
  note: string;
  dossier: Record<string, unknown>;
  /** M4: the fixtures may carry the turns of the two new topologies. */
  turns: { role: SpeakerRole; text: string }[];
  expected?: Record<string, unknown>;
  recordedExtractions?: Record<string, Extraction>;
}

/** Read a dialogue fixture. */
export function readDialogueFixture(path?: string): DialogueFixture {
  const file = path
    ? resolve(path)
    : resolve(REPO_ROOT, 'fixtures/dialogues/case-teen-school.json');
  return JSON.parse(readFileSync(file, 'utf-8')) as DialogueFixture;
}

/** Turn the recorded extractions of a fixture into mock records. */
export function toMockRecords(fixture: DialogueFixture): MockExtraction[] {
  const records: MockExtraction[] = [];
  for (const [match, extraction] of Object.entries(fixture.recordedExtractions ?? {})) {
    records.push({ match, extraction });
  }
  return records;
}

/** Build a mock extractor for a dialogue fixture. */
export function fixtureExtractor(fixture: DialogueFixture): MockExtractor {
  return new MockExtractor({ records: toMockRecords(fixture) });
}
