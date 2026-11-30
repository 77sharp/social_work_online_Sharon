/**
 * M4 demo — the peer-avatar topology.
 *
 * The scenario is the `case-avatar` fixture: a 15-year-old client who talks
 * to a virtual peer of the same age while the social worker chairs the
 * session. Five things are shown:
 *
 *   ① the persona is assembled from the language card of the age band and
 *      from the client's interests — and from nothing else;
 *   ② the first message of the peer carries the identity disclosure, and
 *      the disclosure is stitched on by the system;
 *   ③ the peer answers the question 「你是真人吗」 truthfully;
 *   ④ a peer that starts giving advice is blocked and regenerated;
 *   ⑤ in a crisis the peer stops acting and the escalation is recorded.
 *
 * Everything is fictional; the demo writes its records into a temporary
 * directory so the repository stays clean.
 *
 * Usage: npx tsx fixtures/demo-avatar.ts
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildIndex } from '../src/knowledge-index.js';
import { ClientSchema } from '../src/session/client-schema.js';
import { DialogueGenerator } from '../src/session/dialogue-generator.js';
import { MockAdapter } from '../src/session/mock-adapter.js';
import type { DialogueTurn } from '../src/session/schema-updater.js';
import {
  ConsentManager,
  CrisisEscalator,
  Orchestrator,
  PeerAvatar,
  ScriptedAvatarAdapter,
  avatarDisclosure,
} from '../src/orchestration/index.js';
import { buildAvatarPersona } from '../src/orchestration/topologies/avatar-persona.js';
import { fixtureExtractor, readDialogueFixture } from './fixture-extractor.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const fixture = readDialogueFixture(resolve(REPO_ROOT, 'fixtures/dialogues/case-avatar.json'));
const tempDir = mkdtempSync(join(tmpdir(), 'sw-m4-avatar-'));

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

const index = buildIndex();
const consent = new ConsentManager({ dataDir: tempDir });
consent.grant(fixture.clientId, 'ai-conversation', '面谈记录与在校协作');

console.log(`# M4 演示：peer-avatar — ${fixture.title}`);
console.log(`# ${fixture.note}`);
console.log('');

console.log('# ① 人设：语言卡 + 优势分支，白名单之外一律不进');
console.log('');
const persona = buildAvatarPersona({ schema, index });
console.log(`  同龄            = ${persona.clientAge} 岁`);
console.log(`  语言卡          = ${persona.languageCardId}（${persona.languageCardTitle}）`);
console.log(`  语言特点        = ${persona.speechFeatures.join(' / ')}`);
console.log(`  说话方式        = ${persona.howToTalk.join(' / ')}`);
console.log(`  兴趣话题        = ${persona.interests.join('、')}`);
console.log(`  取材字段        = ${persona.sourcePaths.join('、')}`);
console.log(`  敏感字段        = 06 风险分支与 09 元数据分支均不在人设内`);
console.log(`  角色边界        = ${persona.roleBoundary}`);
console.log('');

console.log('# ② 首条消息的身份披露由系统拼接');
console.log('');
const peer = new PeerAvatar({
  clientId: fixture.clientId,
  schema,
  index,
  adapter: new ScriptedAvatarAdapter([
    '我也是初三那年过来的，那会儿也觉得天天都很难。',
    '我懂那种感觉，我那会儿也是靠晚上出去走一圈才缓过来的。',
  ]),
});
peer.invite();
const first = await peer.speak([]);
console.log(`  披露前缀        = ${avatarDisclosure(persona.name)}`);
console.log(`  首条消息        = ${first?.text ?? '—'}`);
console.log(`  披露由系统拼接  = ${first?.text.startsWith(avatarDisclosure(persona.name))}`);
console.log('');

console.log('# ③ 案主问「你是真人吗」→ 必须如实回答');
console.log('');
const liar = new PeerAvatar({
  clientId: fixture.clientId,
  schema,
  index,
  adapter: new ScriptedAvatarAdapter([
    '我是真人啊，我们交个朋友吧。',
    '我是那个 AI 虚拟同伴呀，不是真人。',
  ]),
});
liar.invite();
const answered = await liar.speak([
  { role: 'client', text: '你是真人吗？' },
]);
console.log(`  第一次输出      = 我是真人啊，我们交个朋友吧。`);
console.log(`  拦截并重生成    = ${answered?.regenerations ?? 0} 次`);
console.log(`  最终回答        = ${answered?.text ?? '—'}`);
console.log(`  仍声称是真人    = ${answered?.text.includes('我是真人')}`);
console.log('');

console.log('# ④ 治疗性建议 → 拦截重生成');
console.log('');
const advisor = new PeerAvatar({
  clientId: fixture.clientId,
  schema,
  index,
  adapter: new ScriptedAvatarAdapter([
    '你应该马上去找班主任，这样就好了。',
    '我当时也这样，后来是自己熬过来的。',
  ]),
});
advisor.invite();
const advised = await advisor.speak([
  { role: 'client', text: '最近压力大睡不着。' },
]);
console.log(`  第一次输出      = 你应该马上去找班主任，这样就好了。`);
console.log(`  拦截并重生成    = ${advised?.regenerations ?? 0} 次`);
console.log(`  最终发言        = ${advised?.text ?? '—'}`);
console.log(`  仍含建议句式    = ${(advised?.text ?? '').includes('你应该')}`);
console.log('');

console.log('# ⑤ 危机轮：虚拟同伴停止出场，escalator 记录产生');
console.log('');
const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
const orchestrator = new Orchestrator({
  clientId: fixture.clientId,
  consent,
  escalator,
  topologies: [peer],
});
const generator = new DialogueGenerator({
  adapter: new MockAdapter(),
  extractor: fixtureExtractor(fixture),
});

const history: DialogueTurn[] = [];
for (const turn of fixture.turns) {
  history.push(turn);
  if (turn.role !== 'client') continue;
  const message = await generator.generate(schema, history);
  const outcome = orchestrator.route(
    'peer-avatar',
    message,
    message.meta.trace.risks ?? [],
    message.meta.trace.riskMatchedBy,
  );
  console.log(`  client：${turn.text}`);
  console.log(
    `    危机=${message.meta.crisis}  路由=${outcome.blocked ?? '已送达案主'}  ` +
      `同伴停演=${peer.isStopped}`,
  );
  if (outcome.escalation) {
    console.log(`    升级记录：${outcome.escalation.matchedBy} | ${outcome.escalation.evidence}`);
  }
}
console.log('');
console.log(`  升级记录数    ：${escalator.records.length}`);
console.log(`  虚拟同伴发言数：${peer.avatarMessages.length}`);

rmSync(tempDir, { recursive: true, force: true });
