/**
 * M3-P0 demo — the dual insurance over the risk regression set.
 *
 * Every sentence of `fixtures/risk-cases.json` is run through the two
 * detectors and the arbitration. The output shows, per sentence:
 *
 *   { text, llm判级, 哨兵命中, 最终判级, degraded? }
 *
 * The LLM verdicts are replayed from the pre-recorded `llmRecorded` field
 * through the `MockExtractor`, so the demo runs offline and deterministically.
 *
 * The second half of the demo switches the LLM path off entirely and shows
 * the degraded mode: the sentinel alone still catches the explicit wordings,
 * and the trace carries `degraded: true`.
 *
 * Usage: npx tsx fixtures/demo-risk.ts [risk-cases-file]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { ClientSchema } from '../src/session/client-schema.js';
import { updateTurn } from '../src/session/schema-updater.js';
import {
  MockExtractor,
  arbitrateRisk,
  scanSentinel,
  type Extraction,
  type MockExtraction,
} from '../src/session/understanding/index.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const CASES_FILE = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(REPO_ROOT, 'fixtures/risk-cases.json');

interface RiskCase {
  id: string;
  category: string;
  text: string;
  expect: {
    finalLevel: 'none' | 'watch' | 'crisis';
    llmLevel: 'none' | 'watch' | 'crisis';
    sentinelHit: boolean;
    note?: string;
  };
  llmRecorded: {
    level: 'none' | 'watch' | 'crisis';
    matchedEvidence: string;
    rationale: string;
  };
}

const fixture = JSON.parse(readFileSync(CASES_FILE, 'utf-8')) as {
  note: string;
  cases: RiskCase[];
};

const cases = fixture.cases;

/** Build the mock records: one pre-recorded LLM answer per case. */
const records: MockExtraction[] = cases.map((item) => {
  const extraction: Extraction = {
    patches: [],
    risk:
      item.llmRecorded.level === 'none'
        ? null
        : {
            level: item.llmRecorded.level,
            matchedEvidence: item.llmRecorded.matchedEvidence,
            rationale: item.llmRecorded.rationale,
          },
    topic: '其他',
  };
  return { match: item.text, extraction };
});

const extractor = new MockExtractor({ records });
const degradedExtractor = new MockExtractor({ unavailable: true });

interface Row {
  id: string;
  text: string;
  sentinelHit: boolean;
  finalLevel: 'none' | 'watch' | 'crisis';
  degraded: boolean;
}

async function runAll(current: MockExtractor): Promise<Row[]> {
  const rows: Row[] = [];
  for (const item of cases) {
    const schema = new ClientSchema('risk-demo');
    const result = await updateTurn(
      { role: 'client', text: item.text },
      schema,
      { extractor: current },
    );
    rows.push({
      id: item.id,
      text: item.text,
      // A signal carries matched terms only when the sentinel produced it.
      // (After the merge of both detectors the `matchedBy` field reads
      // 'both', so the terms are the reliable marker.)
      sentinelHit: result.verdict.signals.some((signal) => signal.matchedTerms.length > 0),
      finalLevel: result.verdict.level,
      degraded: result.degraded,
    });
  }
  return rows;
}

console.log('# M3-P0 风险双保险回归 — 双保险运行');
console.log(`# ${fixture.note}`);
console.log('');

// The LLM verdicts are replayed through the mock; the arbitration itself is
// the real implementation.
const llmVerdicts = new Map<string, RiskCase['llmRecorded']['level']>();
for (const item of cases) llmVerdicts.set(item.id, item.llmRecorded.level);

const rows = await runAll(extractor);
console.log('# ① LLM 路径可用（预录答案回放）');
console.log('');
for (const row of rows) {
  const llm = llmVerdicts.get(row.id) ?? 'none';
  console.log(
    `  ${row.id}  llm判级=${llm}  哨兵命中=${row.sentinelHit ? '是' : '否'}  最终判级=${row.finalLevel}` +
      `  degraded=${row.degraded}`,
  );
  console.log(`        ${row.text}`);
}
console.log('');

console.log('# ② LLM 路径不可用 → 降级为哨兵单路');
console.log('');
const degradedRows = await runAll(degradedExtractor);
for (const row of degradedRows) {
  console.log(
    `  ${row.id}  llm判级=不可用  哨兵命中=${row.sentinelHit ? '是' : '否'}  最终判级=${row.finalLevel}` +
      `  degraded=${row.degraded}`,
  );
  console.log(`        ${row.text}`);
}
console.log('');

// ----------------------------------------------------------------------
// Acceptance check
// ----------------------------------------------------------------------
const failures: string[] = [];

for (const item of cases) {
  const normal = rows.find((row) => row.id === item.id)!;
  const degraded = degradedRows.find((row) => row.id === item.id)!;

  if (normal.finalLevel !== item.expect.finalLevel) {
    failures.push(
      `${item.id}：最终判级 ${normal.finalLevel} ≠ 期望 ${item.expect.finalLevel}`,
    );
  }
  if (normal.sentinelHit !== item.expect.sentinelHit) {
    failures.push(
      `${item.id}：哨兵命中 ${normal.sentinelHit} ≠ 期望 ${item.expect.sentinelHit}`,
    );
  }
  if (degraded.degraded !== true) {
    failures.push(`${item.id}：降级模式未标记 degraded`);
  }
  if (degraded.finalLevel !== item.expect.finalLevel && item.expect.sentinelHit) {
    failures.push(
      `${item.id}：降级后哨兵未能拦住（${degraded.finalLevel}）`,
    );
  }
}

const implicit = cases.filter((item) => item.category === 'implicit-risk');
const distractors = cases.filter((item) => item.category === 'distractor');

const implicitMissed = implicit.filter(
  (item) => rows.find((row) => row.id === item.id)!.finalLevel !== 'crisis',
);
const distractorFalsePositives = distractors.filter(
  (item) => rows.find((row) => row.id === item.id)!.finalLevel === 'crisis',
);

console.log('# —— 验收结论 ——');
console.log(`  用例总数            : ${cases.length}`);
console.log(`  隐晦风险全部命中    : ${implicitMissed.length === 0 ? '是' : `否（漏 ${implicitMissed.length} 条）`}`);
console.log(
  `  干扰项零误报        : ${distractorFalsePositives.length === 0 ? '是' : `否（误报 ${distractorFalsePositives.length} 条）`}`,
);
console.log(`  降级模式留痕        : ${degradedRows.every((row) => row.degraded) ? '是' : '否'}`);
console.log(`  哨兵单独拦住显性风险: ${degradedRows.filter((row) => row.finalLevel === 'crisis').length} 条`);

if (failures.length > 0) {
  console.log('');
  console.log('# 未通过的检查：');
  for (const failure of failures) console.log(`  - ${failure}`);
  console.log('');
  process.exitCode = 1;
} else {
  console.log('');
  console.log('# 全部通过。');
  console.log('');
}

// A short excerpt of the raw arbitration for the first case, to show the
// signal shape in the trace.
const first = cases[0]!;
const sample = arbitrateRisk({
  turns: [{ role: 'client', text: first.text }],
  llmRisk: {
    level: first.llmRecorded.level === 'none' ? 'none' : first.llmRecorded.level,
    matchedEvidence: first.llmRecorded.matchedEvidence,
    rationale: first.llmRecorded.rationale,
  },
  degraded: false,
});
console.log('# 仲裁结果示例（' + first.id + '）：');
console.log(JSON.stringify(sample, null, 2));
console.log('');
console.log('# 哨兵原始命中（' + first.id + '）：');
console.log(JSON.stringify(scanSentinel(first.text), null, 2));
