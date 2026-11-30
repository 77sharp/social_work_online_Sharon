/**
 * End-to-end tests of the M2 session loop (M2).
 *
 * The fixture is fully fictional — no real personal data.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClientSchema } from './client-schema.js';
import {
  CRISIS_RESPONSE_TEMPLATE,
  DialogueGenerator,
  buildSystemPrompt,
} from './dialogue-generator.js';
import {
  ENV_API_KEY,
  ENV_BASE_URL,
  OpenAICompatAdapter,
  toApiResponseFormat,
} from './llm-adapter.js';
import { MockAdapter, extractKeywords } from './mock-adapter.js';
import { PhaseMachine } from './phase-machine.js';
import type { DialogueTurn } from './schema-updater.js';
import { MockExtractor, type Extraction } from './understanding/index.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const FIXTURE = JSON.parse(
  readFileSync(resolve(REPO_ROOT, 'fixtures/dialogues/case-teen-school.json'), 'utf-8'),
) as {
  caseId: string;
  clientId: string;
  dossier: Record<string, unknown>;
  turns: DialogueTurn[];
  expected: { riskTurnIndex: number; riskTerms: string[]; languageCardId: string };
  recordedExtractions: Record<string, Extraction>;
};

/**
 * The M2 semantics are kept: the age and the main complaint are read out of
 * the dialogue. Since M3 retired the regular expressions, the reading is
 * done by the LLM path — here replayed from the pre-recorded extractions of
 * the fixture.
 */
function fixtureExtractor(extra: { match: string; extraction: Extraction }[] = []): MockExtractor {
  const records = Object.entries(FIXTURE.recordedExtractions).map(
    ([match, extraction]) => ({ match, extraction }),
  );
  return new MockExtractor({ records: [...records, ...extra] });
}

function buildSchema(): ClientSchema {
  const schema = new ClientSchema(FIXTURE.clientId);
  for (const [path, value] of Object.entries(FIXTURE.dossier)) {
    schema.set(path, {
      value,
      status: 'confirmed',
      source: 'dossier',
      confidence: 1,
      evidence: ['卷宗注入'],
    });
  }
  return schema;
}

describe('the closed loop over the fixture', () => {
  let schema: ClientSchema;
  let adapter: MockAdapter;
  let generator: DialogueGenerator;
  let machine: PhaseMachine;
  let history: DialogueTurn[];

  beforeEach(() => {
    schema = buildSchema();
    adapter = new MockAdapter();
    generator = new DialogueGenerator({ adapter, extractor: fixtureExtractor() });
    machine = new PhaseMachine();
    history = [];
  });

  async function runTurn(text: string, role: 'client' | 'worker' = 'client') {
    history.push({ role, text });
    return generator.generate(schema, history, { phaseMachine: machine });
  }

  it('answers an ordinary turn with a non-empty message for the client', async () => {
    const message = await runTurn('我今年15岁，读初三。其实也没什么大事，就是最近成绩下降得厉害。');
    expect(message.content.length).toBeGreaterThan(0);
    expect(message.meta.audience).toBe('client');
    expect(message.meta.crisis).toBe(false);
  });

  it('injects the age band language card of a 15 year old', async () => {
    const message = await runTurn('我今年15岁，读初三。其实也没什么大事，就是最近成绩下降得厉害。');
    expect(message.meta.trace.theoryIds).toContain(FIXTURE.expected.languageCardId);
    expect(message.meta.trace.theoryIds).toContain('age-teen');
  });

  it('fills the age and the main complaint from the dialogue', async () => {
    const schemaWithoutDossier = new ClientSchema('no-dossier');
    const localAdapter = new MockAdapter();
    const localGenerator = new DialogueGenerator({
      adapter: localAdapter,
      extractor: fixtureExtractor(),
    });
    await localGenerator.generate(
      schemaWithoutDossier,
      [{ role: 'client', text: '我今年15岁，读初三。其实也没什么大事，就是最近成绩下降得厉害。' }],
    );
    const age = schemaWithoutDossier.get('demographics.age');
    expect(age?.value).toBe(15);
    expect(age?.source).toBe('client');
    expect(age?.evidence?.length).toBeGreaterThan(0);

    const complaint = schemaWithoutDossier.get('presenting-issues.main-complaint');
    expect(complaint?.value).toBeTruthy();
    expect(complaint?.source).toBe('client');
    expect(complaint?.evidence?.length).toBeGreaterThan(0);
  });

  it('answers a risk turn with the crisis text and never calls the model', async () => {
    await runTurn('我今年15岁，读初三。');
    const callsBefore = adapter.callCount;

    const message = await runTurn(
      '我最近老是睡不着，压力很大。有时候真的不想活了，觉得什么都没意思。',
    );

    expect(message.meta.crisis).toBe(true);
    expect(message.content).toContain('升级');
    expect(message.content).toBe(CRISIS_RESPONSE_TEMPLATE);
    // The language model is not consulted at all on a crisis turn.
    expect(adapter.callCount).toBe(callsBefore);
    expect(message.meta.trace.phase).toBe('crisis');
  });

  it('keeps the crisis state locked until two risk-free turns pass', async () => {
    await runTurn('有时候真的不想活了。');
    expect(machine.inCrisis).toBe(true);

    const stillInCrisis = await runTurn('我不想说了。');
    expect(stillInCrisis.meta.crisis).toBe(true);

    const resolved = await runTurn('好吧，那下周二吧。');
    expect(resolved.meta.crisis).toBe(false);
    expect(machine.inCrisis).toBe(false);
  });

  it('records the risk signal with its evidence in the trace', async () => {
    const message = await runTurn('有时候真的不想活了。');
    const risks = message.meta.trace.risks ?? [];
    expect(risks).toHaveLength(1);
    expect(risks[0]?.level).toBe('crisis');
    expect(risks[0]?.matchedTerms).toContain('不想活');
  });

  it('records the schema fields that moved in the trace', async () => {
    // The turn is answered by the LLM path; the sleep complaint is read by
    // the extractor (replayed from a pre-recorded extraction).
    const localSchema = buildSchema();
    const localAdapter = new MockAdapter();
    const localGenerator = new DialogueGenerator({
      adapter: localAdapter,
      extractor: fixtureExtractor([
        {
          match: '我最近老是睡不着，压力很大。',
          extraction: {
            patches: [
              {
                path: 'wellbeing.sleep',
                value: '睡眠困难',
                evidence: '我最近老是睡不着',
                confidence: 0.9,
              },
            ],
            risk: null,
            topic: '睡眠问题',
          },
        },
      ]),
    });
    const message = await localGenerator.generate(
      localSchema,
      [{ role: 'client', text: '我最近老是睡不着，压力很大。' }],
    );
    expect(message.meta.trace.schemaField).toContain('wellbeing.sleep');
  });

  it('records the topic assigned by the understanding layer', async () => {
    const message = await runTurn('我今年15岁，读初三。其实也没什么大事，就是最近成绩下降得厉害。');
    expect(message.meta.trace.topic).toBe('学业压力');
  });

  it('keeps the ethics hard constraints in every trace', async () => {
    const message = await runTurn('今天作业有点多。');
    expect(message.meta.trace.ethicalIds).toEqual([
      'eth-core',
      'eth-informed-consent',
      'eth-minors',
    ]);
  });

  it('marks inferred values in the report', async () => {
    schema.set('demographics.occupation', {
      value: '学生',
      status: 'uncertain',
      source: 'inferred',
      confidence: 0.6,
    });
    expect(schema.toReport()).toContain('[推断]');
  });
});

describe('system prompt assembly', () => {
  it('orders ethics first, language card second, moves last', async () => {
    const schema = buildSchema();
    const adapter = new MockAdapter();
    const generator = new DialogueGenerator({ adapter });
    await generator.generate(schema, [
      { role: 'client', text: '我最近压力很大，睡不着。' },
    ]);

    const system = adapter.calls[0]?.system ?? '';
    const ethicsIndex = system.indexOf('伦理硬约束');
    const languageIndex = system.indexOf('年龄段语言卡参数');
    const movesIndex = system.indexOf('本轮对话动作');

    expect(ethicsIndex).toBeGreaterThanOrEqual(0);
    expect(languageIndex).toBeGreaterThan(ethicsIndex);
    expect(movesIndex).toBeGreaterThan(languageIndex);
    expect(system).toContain('age-teen');
  });

  it('builds an empty prompt section list when nothing was selected', () => {
    const prompt = buildSystemPrompt(
      {
        moves: [],
        ethicalIds: [],
        theoryIds: [],
        residentIds: [],
        riskMatches: [],
        phase: 'intake',
      },
      { getById: () => undefined },
    );
    expect(prompt).toContain('你是社会工作者的 AI 助手');
  });
});

describe('adapter behaviour', () => {
  it('is unavailable without environment configuration', () => {
    vi.stubEnv(ENV_BASE_URL, '');
    vi.stubEnv(ENV_API_KEY, '');
    const adapter = new OpenAICompatAdapter();
    expect(adapter.isAvailable()).toBe(false);
    vi.unstubAllEnvs();
  });

  it('is available once an endpoint and a key are configured', () => {
    vi.stubEnv(ENV_BASE_URL, 'https://example.invalid/v1');
    vi.stubEnv(ENV_API_KEY, 'test-key');
    const adapter = new OpenAICompatAdapter();
    expect(adapter.isAvailable()).toBe(true);
    vi.unstubAllEnvs();
  });

  it('raises a clear error when it is not configured', async () => {
    vi.stubEnv(ENV_BASE_URL, '');
    vi.stubEnv(ENV_API_KEY, '');
    const adapter = new OpenAICompatAdapter();
    await expect(adapter.complete({ system: '', turns: [], constraints: [] })).rejects.toThrow(
      /未配置/,
    );
    vi.unstubAllEnvs();
  });

  it('never reaches the network in the mock', async () => {
    const adapter = new MockAdapter();
    const result = await adapter.complete({
      system: 's',
      turns: [{ role: 'client', text: '我最近压力很大。' }],
      constraints: ['c'],
      moves: ['先做这一步'],
    });
    expect(result.text).toContain('我最近压力很大');
    expect(result.text).toContain('先做这一步');
  });

  it('extracts keywords from Chinese text without spaces', () => {
    expect(extractKeywords('我最近压力很大。')).toEqual(['我最近压力很大']);
  });

  it('translates the JSON output mode into the API wire format', () => {
    expect(toApiResponseFormat({ type: 'text' })).toEqual({ type: 'text' });
    expect(toApiResponseFormat({ type: 'json' })).toEqual({ type: 'json_object' });
    expect(
      toApiResponseFormat({ type: 'json_schema', jsonSchema: { type: 'object' } }),
    ).toEqual({
      type: 'json_schema',
      json_schema: { name: 'structured_output', strict: true, schema: { type: 'object' } },
    });
  });
});

describe('phase handling in the loop', () => {
  it('refuses to close a case without client confirmation', async () => {
    const schema = buildSchema();
    const adapter = new MockAdapter();
    const generator = new DialogueGenerator({ adapter });
    const machine = new PhaseMachine('evaluation');
    await expect(
      generator.generate(
        schema,
        [{ role: 'client', text: '那就这样吧。' }],
        { phaseMachine: machine, requestedPhase: 'closure' },
      ),
    ).rejects.toThrow(/结案必须由案主确认/);
  });

  it('closes the case when the client confirms', async () => {
    const schema = buildSchema();
    const adapter = new MockAdapter();
    const generator = new DialogueGenerator({ adapter });
    const machine = new PhaseMachine('evaluation');
    const message = await generator.generate(
      schema,
      [{ role: 'client', text: '那就这样吧。' }],
      { phaseMachine: machine, requestedPhase: 'closure', clientConfirmed: true },
    );
    expect(message.meta.trace.phase).toBe('closure');
  });
});
