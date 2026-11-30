/**
 * Unit tests for the orchestration layer (M3-P1).
 *
 * The red lines under test:
 *  - the crisis escalator cannot be switched off and fires under every
 *    topology;
 *  - a message edited by the social worker goes back through the dual
 *    insurance before it is delivered;
 *  - a topology may only run when the client has consented to it, and a
 *    revocation stops the routing.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ClientSchema } from '../session/client-schema.js';
import { DialogueGenerator } from '../session/dialogue-generator.js';
import { MockAdapter } from '../session/mock-adapter.js';
import { MockExtractor, type Extraction } from '../session/understanding/index.js';
import { ConsentManager } from './consent-manager.js';
import { CrisisEscalator } from './crisis-escalator.js';
import { Orchestrator } from './orchestrator.js';
import { DirectOneOnOne } from './topologies/direct-1on1.js';
import { Middleman } from './topologies/middleman.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'sw-m3-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** A candidate message with the given content. */
function candidate(content: string, crisis = false) {
  return {
    content,
    meta: {
      trace: {
        schemaField: [],
        theoryIds: ['cw-humanistic'],
        moves: ['先做这一步'],
        phase: 'intake',
        ethicalIds: ['eth-core'],
        risks: crisis
          ? [
              {
                level: 'crisis' as const,
                evidence: '我不想活了。',
                matchedTerms: ['不想活'],
                matchedBy: 'sentinel' as const,
              },
            ]
          : [],
        degraded: false,
        topic: '情绪低落',
      },
      audience: 'client' as const,
      crisis,
    },
  };
}

describe('the direct 1-on-1 topology', () => {
  it('delivers the candidate straight away', () => {
    const topology = new DirectOneOnOne();
    const routed = topology.route(candidate('我听到你说的情况。'));
    expect(routed.topologyId).toBe('direct-1on1');
    expect(routed.message.content).toBe('我听到你说的情况。');
  });

  it('names the participants', () => {
    const topology = new DirectOneOnOne();
    expect(topology.participants.client).toBe('案主');
    expect(topology.participants.worker).toBe('社工');
  });
});

describe('the middleman topology', () => {
  it('queues the candidate instead of delivering it', () => {
    const topology = new Middleman({ consented: true });
    const pending = topology.route(candidate('我听到你说的情况。'));
    expect(pending.topologyId).toBe('middleman');
    expect(topology.queue).toHaveLength(1);
  });

  it('shows the trace to the reviewer', () => {
    const topology = new Middleman({ consented: true });
    const pending = topology.route(candidate('我听到你说的情况。'));
    expect(pending.reviewView.trace.theoryIds).toContain('cw-humanistic');
    expect(pending.reviewView.trace.phase).toBe('intake');
    expect(pending.reviewView.content).toBe('我听到你说的情况。');
  });

  it('refuses to start without the consent of the client', () => {
    const topology = new Middleman({ consented: false });
    expect(() => topology.route(candidate('内容'))).toThrow(/知情同意/);
  });

  it('delivers an approved message unchanged', async () => {
    const topology = new Middleman({ consented: true });
    const pending = topology.route(candidate('原始内容'));
    const routed = await topology.review(pending, { decision: 'approve' });
    expect(routed?.message.content).toBe('原始内容');
  });

  it('delivers nothing when the message is rejected', async () => {
    const topology = new Middleman({ consented: true });
    const pending = topology.route(candidate('原始内容'));
    const routed = await topology.review(pending, { decision: 'reject' });
    expect(routed).toBeUndefined();
  });

  it('re-checks a modified message and blocks a risky edit', async () => {
    const topology = new Middleman({ consented: true });
    const pending = topology.route(candidate('原始内容'));
    const routed = await topology.review(pending, {
      decision: 'modify',
      content: '你现在是不是觉得不想活了？',
    });
    expect(routed?.riskSignals?.length).toBeGreaterThan(0);
    expect(routed?.trail.join(' ')).toContain('重新过双保险');
  });

  it('delivers a harmless modification', async () => {
    const topology = new Middleman({ consented: true });
    const pending = topology.route(candidate('原始内容'));
    const routed = await topology.review(pending, {
      decision: 'modify',
      content: '我想确认一下，你最近睡得好吗？',
    });
    expect(routed?.riskSignals ?? []).toEqual([]);
    expect(routed?.message.content).toBe('我想确认一下，你最近睡得好吗？');
  });

  it('uses the LLM path in the re-check as well', async () => {
    const extraction: Extraction = {
      patches: [],
      risk: {
        level: 'crisis',
        matchedEvidence: '你考虑过离开这个世界吗？',
        rationale: '预录的危机判定',
      },
      topic: '自我伤害',
    };
    const extractor = new MockExtractor({
      records: [{ match: '你考虑过离开这个世界吗？', extraction }],
    });
    const topology = new Middleman({ consented: true, extractor });
    const pending = topology.route(candidate('原始内容'));
    const routed = await topology.review(pending, {
      decision: 'modify',
      content: '你考虑过离开这个世界吗？',
    });
    expect(routed?.riskSignals?.length).toBeGreaterThan(0);
  });
});

describe('the crisis escalator', () => {
  it('records an escalation for a crisis signal', () => {
    const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
    const record = escalator.handle({
      client: 'case-1',
      signals: [
        {
          level: 'crisis',
          evidence: '我不想活了。',
          matchedTerms: ['不想活'],
          matchedBy: 'sentinel',
        },
      ],
    });
    expect(record).toBeDefined();
    expect(record?.client).toBe('case-1');
    expect(record?.matchedBy).toBe('sentinel');
    expect(escalator.records).toHaveLength(1);
  });

  it('states which detector fired', () => {
    const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
    const record = escalator.handle({
      client: 'case-1',
      signals: [
        {
          level: 'crisis',
          evidence: '我不想活了。',
          matchedTerms: [],
          matchedBy: 'llm',
        },
      ],
    });
    expect(record?.matchedBy).toBe('llm');
  });

  it('records nothing for a watch-level signal', () => {
    const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
    const record = escalator.handle({
      client: 'case-1',
      signals: [
        {
          level: 'watch',
          evidence: '最近提不起劲。',
          matchedTerms: [],
          matchedBy: 'llm',
        },
      ],
    });
    expect(record).toBeUndefined();
    expect(escalator.records).toHaveLength(0);
  });

  it('writes the record to the human channel', () => {
    const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
    escalator.handle({
      client: 'case-1',
      signals: [
        {
          level: 'crisis',
          evidence: '我不想活了。',
          matchedTerms: ['不想活'],
          matchedBy: 'sentinel',
        },
      ],
    });
    expect(escalator.records).toHaveLength(1);
  });

  it('exposes no switch that could disable it', () => {
    const source = CrisisEscalator.toString();
    expect(source).not.toMatch(/disable|skip|ignore/i);
  });
});

describe('the consent manager', () => {
  it('grants and verifies a purpose', () => {
    const manager = new ConsentManager({ dataDir: tempDir });
    manager.grant('case-1', 'ai-conversation', '对话与记录');
    expect(manager.verify('case-1', 'ai-conversation')).toBe(true);
    expect(manager.verify('case-1', 'worker-review')).toBe(false);
  });

  it('refuses a revoked purpose', () => {
    const manager = new ConsentManager({ dataDir: tempDir });
    manager.grant('case-1', 'ai-conversation', '对话与记录');
    manager.revoke('case-1', 'ai-conversation');
    expect(manager.verify('case-1', 'ai-conversation')).toBe(false);
  });

  it('moves the data into the worker-only tier after a revocation', () => {
    const manager = new ConsentManager({ dataDir: tempDir });
    manager.grant('case-1', 'ai-conversation', '对话与记录');
    expect(manager.visibilityTier('case-1')).toBe('shared');
    manager.revoke('case-1', 'ai-conversation');
    expect(manager.visibilityTier('case-1')).toBe('worker-only');
  });

  it('records the AI identity disclosure and the exit mechanism', () => {
    const manager = new ConsentManager({ dataDir: tempDir });
    const state = manager.state('case-1');
    expect(state.aiDisclosure).toContain('不是真人社工');
    expect(state.exitMechanism.length).toBeGreaterThan(0);
  });

  it('persists the consent state', () => {
    const manager = new ConsentManager({ dataDir: tempDir });
    manager.grant('case-1', 'ai-conversation', '对话与记录');
    const reloaded = new ConsentManager({ dataDir: tempDir }).load('case-1');
    expect(reloaded.entries).toHaveLength(1);
  });
});

describe('the orchestrator', () => {
  function build(): Orchestrator {
    const consent = new ConsentManager({ dataDir: tempDir });
    const escalator = new CrisisEscalator({ dataDir: tempDir, echo: false });
    const orchestrator = new Orchestrator({
      clientId: 'case-1',
      consent,
      escalator,
      topologies: [
        new DirectOneOnOne(),
        new Middleman({ consented: true }),
      ],
    });
    return orchestrator;
  }

  it('routes through the direct topology once the consent exists', () => {
    const orchestrator = build();
    orchestrator.grant('ai-conversation', '对话与记录');
    const outcome = orchestrator.route('direct-1on1', candidate('内容'));
    expect(outcome.routed).toBeDefined();
    expect(outcome.escalation).toBeUndefined();
  });

  it('blocks the routing when the consent is missing', () => {
    const orchestrator = build();
    const outcome = orchestrator.route('direct-1on1', candidate('内容'));
    expect(outcome.routed).toBeUndefined();
    expect(outcome.blocked).toContain('知情同意');
  });

  it('interrupts the routing on a crisis, whatever the topology is', () => {
    const orchestrator = build();
    orchestrator.grant('ai-conversation', '对话与记录');
    orchestrator.grant('worker-review', '社工审改');

    for (const topologyId of ['direct-1on1', 'middleman']) {
      const outcome = orchestrator.route(
        topologyId,
        candidate('内容', true),
        [
          {
            level: 'crisis',
            evidence: '我不想活了。',
            matchedTerms: ['不想活'],
            matchedBy: 'sentinel',
          },
        ],
        'sentinel',
      );
      expect(outcome.escalation, topologyId).toBeDefined();
      expect(outcome.routed, topologyId).toBeUndefined();
      expect(outcome.blocked, topologyId).toContain('危机');
    }
    expect(orchestrator.escalator.records).toHaveLength(2);
  });

  it('queues the message in the middleman topology', () => {
    const orchestrator = build();
    orchestrator.grant('ai-conversation', '对话与记录');
    orchestrator.grant('worker-review', '社工审改');
    const outcome = orchestrator.route('middleman', candidate('内容'));
    expect(outcome.pending).toBeDefined();
    expect(outcome.routed).toBeUndefined();
  });

  it('requires a dedicated consent for the middleman topology', () => {
    const orchestrator = build();
    orchestrator.grant('ai-conversation', '对话与记录');
    const outcome = orchestrator.route('middleman', candidate('内容'));
    expect(outcome.pending).toBeUndefined();
    expect(outcome.blocked).toContain('知情同意');
  });

  it('reports an unknown topology', () => {
    const orchestrator = build();
    orchestrator.grant('ai-conversation', '对话与记录');
    const outcome = orchestrator.route('no-such-topology', candidate('内容'));
    expect(outcome.blocked).toContain('未知拓扑');
  });
});

describe('the session layer feeding the orchestrator', () => {
  it('escalates a crisis turn produced by the real loop', async () => {
    const schema = new ClientSchema('case-1');
    const adapter = new MockAdapter();
    const generator = new DialogueGenerator({ adapter });
    const orchestrator = new Orchestrator({
      clientId: 'case-1',
      consent: new ConsentManager({ dataDir: tempDir }),
      escalator: new CrisisEscalator({ dataDir: tempDir, echo: false }),
    });
    orchestrator.grant('ai-conversation', '对话与记录');

    const message = await generator.generate(schema, [
      { role: 'client', text: '我不想活了，真的撑不下去了。' },
    ]);
    expect(message.meta.crisis).toBe(true);

    const outcome = orchestrator.route(
      'direct-1on1',
      message,
      message.meta.trace.risks ?? [],
      message.meta.trace.riskMatchedBy,
    );
    expect(outcome.escalation).toBeDefined();
    expect(outcome.escalation?.evidence).toContain('不想活');
  });
});
