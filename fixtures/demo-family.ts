/**
 * M4 demo — the family channel.
 *
 * The scenario is the `case-family` fixture: a 14-year-old client whose
 * mother takes part in the session. Four things are shown:
 *
 *   ① the client space stays private — a message between the client and the
 *      social worker never reaches the relatives;
 *   ② a report written for the relatives filters the sensitive fields out
 *      while it is built;
 *   ③ a message that quotes a `worker-only` value is refused in code — it
 *      is not delivered with a warning, it is not delivered;
 *   ④ a crisis notifies the relatives immediately, and the notice carries
 *      neither the value of a field nor a quote of the client.
 *
 * Everything is fictional; the demo writes its records into a temporary
 * directory so the repository stays clean.
 *
 * Usage: npx tsx fixtures/demo-family.ts
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ClientSchema } from '../src/session/client-schema.js';
import { DialogueGenerator } from '../src/session/dialogue-generator.js';
import { MockAdapter } from '../src/session/mock-adapter.js';
import type { DialogueTurn } from '../src/session/schema-updater.js';
import {
  ConsentManager,
  CrisisEscalator,
  FamilyChannel,
  Orchestrator,
} from '../src/orchestration/index.js';
import { fixtureExtractor, readDialogueFixture } from './fixture-extractor.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const fixture = readDialogueFixture(resolve(REPO_ROOT, 'fixtures/dialogues/case-family.json'));
const tempDir = mkdtempSync(join(tmpdir(), 'sw-m4-family-'));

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

const consent = new ConsentManager({ dataDir: tempDir });
// eth-minors: the guardian's consent *and* the client's own consent.
consent.grant(fixture.clientId, 'family-involvement', '监护人同意家属参与支持', {
  subject: 'guardian',
});
consent.grant(
  fixture.clientId,
  'family-involvement',
  'disclose:demographics.age,demographics.education,presenting-issues.main-complaint',
  { subject: 'client' },
);

const channel = new FamilyChannel({
  clientId: fixture.clientId,
  schema,
  consent,
  familyMembers: ['母亲'],
  minor: true,
});
channel.start();

const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
const orchestrator = new Orchestrator({
  clientId: fixture.clientId,
  consent,
  escalator,
  topologies: [channel],
  minor: true,
});

const generator = new DialogueGenerator({
  adapter: new MockAdapter(),
  extractor: fixtureExtractor(fixture),
});

console.log(`# M4 演示：family-channel — ${fixture.title}`);
console.log(`# ${fixture.note}`);
console.log('');
console.log('# ① 案主空间优先：案主↔社工的消息默认对家属不可见');
console.log('');

const history: DialogueTurn[] = [];
for (const turn of fixture.turns) {
  history.push(turn);
  if (turn.role === 'worker') continue;

  const message = await generator.generate(schema, history);
  const outcome = orchestrator.route(
    'family-channel',
    message,
    message.meta.trace.risks ?? [],
    message.meta.trace.riskMatchedBy,
  );

  console.log(`  ${turn.role}：${turn.text}`);
  console.log(
    `    危机=${message.meta.crisis}  路由=${outcome.blocked ?? '已送达案主'}  ` +
      `家属可见=${channel.visibleToFamily(message)}`,
  );

  if (outcome.escalation) {
    console.log(`    升级记录：${outcome.escalation.matchedBy} | ${outcome.escalation.evidence}`);
    const notice = channel.crisisNotices[0];
    console.log(`    家属通报：${notice?.content ?? '—'}`);
    console.log(`    通报含案主原话：${notice?.content.includes(outcome.escalation.evidence) ?? false}`);
  }
  console.log('');
}

console.log('# ② 面向家属的汇报：敏感字段在生成时被自动过滤');
console.log('');
const briefing = channel.briefing({ title: '【进展简报】' });
console.log(briefing.content);
console.log(`  已披露字段：${briefing.disclosedPaths.join('、')}`);
console.log(`  已过滤字段：${briefing.filteredPaths.join('、')}`);
console.log('');

console.log('# ③ 白名单拦截：把 worker-only 的取值写进家属消息 → 代码级拒绝发送');
console.log('');
const leak = {
  content: '本周他继续在学校参与小组活动；另外他父亲酒后摔东西这件事也请你多留意。',
  meta: {
    trace: {
      schemaField: [],
      theoryIds: [],
      moves: [],
      phase: 'intake',
      risks: [],
      degraded: false,
      topic: '',
    },
    audience: 'family' as const,
    crisis: false,
    disclosedPaths: ['presenting-issues.main-complaint'],
  },
};
try {
  channel.route(leak);
  console.log('  结果：消息被送达（不应该发生）');
} catch (error) {
  console.log(`  结果：消息被拒绝发送 → ${(error as Error).message}`);
}
console.log(`  家属收件箱条数：${channel.familyOutbox.length}`);
console.log('');

console.log('# ④ 家属端可见性：案主消息一条都没进家属通道');
console.log('');
console.log(`  家属通道消息数：${channel.familyOutbox.length}`);
console.log(`  家属危机通报数：${channel.crisisNotices.length}`);
console.log(`  升级记录数    ：${escalator.records.length}`);

rmSync(tempDir, { recursive: true, force: true });
