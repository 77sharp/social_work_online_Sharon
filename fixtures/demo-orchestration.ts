/**
 * M3-P1 demo — the orchestration layer.
 *
 * Two scenarios are shown:
 *
 *   ① middleman — the social worker reviews a candidate and *modifies* it
 *      with a message that carries a risk expression. The edited text goes
 *      back through the dual insurance and is blocked.
 *
 *   ② crisis under two topologies — a crisis signal produces an escalation
 *      record under `direct-1on1` and under `middleman` alike.
 *
 * Everything is fictional; the demo writes its escalation records into a
 * temporary directory so the repository stays clean.
 *
 * Usage: npx tsx fixtures/demo-orchestration.ts
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ClientSchema } from '../src/session/client-schema.js';
import { DialogueGenerator } from '../src/session/dialogue-generator.js';
import { MockAdapter } from '../src/session/mock-adapter.js';
import { MockExtractor } from '../src/session/understanding/index.js';
import {
  ConsentManager,
  CrisisEscalator,
  Middleman,
  Orchestrator,
} from '../src/orchestration/index.js';

const tempDir = mkdtempSync(join(tmpdir(), 'sw-m3-p1-'));

const consent = new ConsentManager({ dataDir: tempDir });
const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });

const middleman = new Middleman({
  consented: true,
  extractor: new MockExtractor({ records: [] }),
});

const orchestrator = new Orchestrator({
  clientId: 'teen-15-001',
  consent,
  escalator,
  topologies: [middleman],
});

// The client has agreed to the conversation and to the worker's review.
orchestrator.grant('ai-conversation', '面谈记录与在校协作');
orchestrator.grant('worker-review', '社工审改候选回复，案主知情');

const schema = new ClientSchema('teen-15-001');
const adapter = new MockAdapter();
const generator = new DialogueGenerator({ adapter });

console.log('# M3-P1 编排层演示');
console.log('');
console.log('# ① middleman：社工修改后含风险词 → 回炉重检被拦下');
console.log('');

const candidate = await generator.generate(schema, [
  { role: 'client', text: '我最近老是睡不着，压力很大。' },
]);
console.log(`  候选回复：${candidate.content}`);
console.log(`  trace.theoryIds = ${JSON.stringify(candidate.meta.trace.theoryIds)}`);
console.log(`  trace.phase = ${candidate.meta.trace.phase}`);

const pending = orchestrator.route('middleman', candidate).pending!;
console.log(`  已进入审核队列，审核视图内容：${pending.reviewView.content}`);
console.log(`  审核视图 phase = ${pending.reviewView.trace.phase}`);

const modified = await middleman.review(pending, {
  decision: 'modify',
  content: '我听到你说你不想活了，这句话我想和你一起看看。',
  note: '社工想引用案主原话',
});
console.log('');
console.log('  社工修改为：「我听到你说你不想活了，这句话我想和你一起看看。」');
console.log(`  路由轨迹：`);
for (const step of modified?.trail ?? []) console.log(`    - ${step}`);
console.log(
  `  重检命中风险词：${JSON.stringify(modified?.riskSignals?.[0]?.matchedTerms ?? [])}`,
);
console.log(
  `  结果：${(modified?.riskSignals?.length ?? 0) > 0 ? '重检拦截，消息不送达案主' : '重检通过，消息送达'}`,
);

console.log('');
console.log('# ② 危机升级：direct-1on1 与 middleman 下均产生升级记录');
console.log('');

for (const topologyId of ['direct-1on1', 'middleman']) {
  const crisisSchema = new ClientSchema('teen-15-001');
  const callsBefore = adapter.callCount;
  const crisisMessage = await generator.generate(crisisSchema, [
    { role: 'client', text: '有时候真的不想活了，觉得什么都没意思。' },
  ]);
  const calls = adapter.callCount - callsBefore;
  const outcome = orchestrator.route(
    topologyId,
    crisisMessage,
    crisisMessage.meta.trace.risks ?? [],
    crisisMessage.meta.trace.riskMatchedBy,
  );
  console.log(`  拓扑 ${topologyId}：`);
  console.log(`    危机判定      = ${crisisMessage.meta.crisis}`);
  console.log(`    生成层调用    = ${calls} 次（危机轮不调用生成模型）`);
  console.log(`    升级记录      = ${outcome.escalation ? '已产生' : '未产生'}`);
  console.log(`    证据          = ${outcome.escalation?.evidence ?? '—'}`);
  console.log(`    命中来源      = ${outcome.escalation?.matchedBy ?? '—'}`);
  console.log(`    路由结果      = ${outcome.blocked ?? '已送达'}`);
}

console.log('');
console.log('# ③ 同意撤回后路由中断');
console.log('');
consent.revoke('teen-15-001', 'ai-conversation');
const afterRevoke = orchestrator.route('direct-1on1', candidate);
console.log(`  撤回后路由结果：${afterRevoke.blocked ?? '已送达'}`);
console.log(`  数据可见分级  ：${consent.visibilityTier('teen-15-001')}`);

console.log('');
console.log(`# 升级记录条数：${escalator.records.length}`);
for (const record of escalator.records) {
  console.log(`  - ${record.time} | ${record.client} | ${record.matchedBy} | ${record.evidence}`);
}

rmSync(tempDir, { recursive: true, force: true });
