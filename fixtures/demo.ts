/**
 * M2 demo — runs the full case-teen-school dialogue through the session layer
 * and prints the trace of every candidate message.
 *
 * Usage: npx tsx fixtures/demo.ts [fixture-file]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { ClientSchema } from '../src/session/client-schema.js';
import { DialogueGenerator } from '../src/session/dialogue-generator.js';
import { MockAdapter } from '../src/session/mock-adapter.js';
import { PhaseMachine } from '../src/session/phase-machine.js';
import type { DialogueTurn } from '../src/session/schema-updater.js';
import { fixtureExtractor, readDialogueFixture } from './fixture-extractor.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const FIXTURE = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(REPO_ROOT, 'fixtures/dialogues/case-teen-school.json');

interface Fixture {
  caseId: string;
  clientId: string;
  title: string;
  note: string;
  dossier: Record<string, unknown>;
  turns: DialogueTurn[];
  expected?: Record<string, unknown>;
}

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf-8')) as Fixture;

const schema = new ClientSchema(fixture.clientId);
for (const [path, value] of Object.entries(fixture.dossier ?? {})) {
  schema.set(path, {
    value,
    status: 'confirmed',
    source: 'dossier',
    confidence: 1,
    evidence: ['卷宗注入'],
  });
}

const adapter = new MockAdapter();
// M3: the understanding layer runs the LLM path. Offline, the pre-recorded
// extractions of the fixture are replayed through the MockExtractor.
const generator = new DialogueGenerator({
  adapter,
  extractor: fixtureExtractor(fixture),
});
const machine = new PhaseMachine();

console.log(`# 案例：${fixture.title}`);
console.log(`# ${fixture.note}`);
console.log(`# 案例编号：${fixture.caseId}`);
console.log('');

const history: DialogueTurn[] = [];
let index = 0;
for (const turn of fixture.turns) {
  history.push(turn);
  if (turn.role === 'worker') {
    console.log(`[${index}] ${turn.role}：${turn.text}`);
    console.log('');
    index += 1;
    continue;
  }

  // M4: a relative (family) and the virtual peer (avatar) speak in the
  // same loop — they are participants, so the understanding layer and the
  // dual insurance run on their turns as well.
  const before = adapter.callCount;
  const message = await generator.generate(schema, history, { phaseMachine: machine });
  const called = adapter.callCount - before;

  console.log(`[${index}] ${turn.role}：${turn.text}`);
  console.log(
    `  → 候选回复（audience=${message.meta.audience}, crisis=${message.meta.crisis}, ` +
      `LLM 调用 ${called} 次, topic=${message.meta.trace.topic || '—'}, ` +
      `degraded=${message.meta.trace.degraded}）`,
  );
  console.log(`    ${message.content}`);
  console.log('    trace = ' + JSON.stringify(message.meta.trace, null, 6).split('\n').join('\n    '));
  console.log('');
  index += 1;
}

console.log('# —— 案主资料报告 ——');
console.log(schema.toReport());
