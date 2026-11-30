/**
 * The routing of the four topologies (M4).
 *
 * M3 covered the escalation, the consent gate and the middleman. M4 adds
 * the two remaining topologies and checks that the orchestrator really
 * switches between all four — a topology that is registered but never
 * routed is a topology that does not exist.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildIndex } from '../knowledge-index.js';
import { ClientSchema } from '../session/client-schema.js';
import { ConsentManager } from './consent-manager.js';
import { CrisisEscalator } from './crisis-escalator.js';
import { Orchestrator } from './orchestrator.js';
import { createTopologies, TOPOLOGY_IDS } from './topology-registry.js';
import { ScriptedAvatarAdapter } from './topologies/peer-avatar.js';
import type { CandidateMessage } from '../session/dialogue-generator.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'sw-m4-routing-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** A candidate message for the client. */
function candidate(content: string): CandidateMessage {
  return {
    content,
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
      audience: 'client',
      crisis: false,
    },
  };
}

/** A schema of a 15-year-old client. */
function teenSchema(): ClientSchema {
  const schema = new ClientSchema('teen-15-004');
  schema.set('demographics.age', {
    value: 15,
    status: 'confirmed',
    source: 'dossier',
    confidence: 1,
  });
  return schema;
}

/** An orchestrator with all four topologies registered. */
function build(): { orchestrator: Orchestrator; consent: ConsentManager } {
  const consent = new ConsentManager({ dataDir: tempDir });
  const schema = teenSchema();
  const topologies = createTopologies({
    clientId: 'teen-15-004',
    schema,
    consent,
    index: buildIndex(),
    adapter: new ScriptedAvatarAdapter(['我上次也这样。']),
  });
  const orchestrator = new Orchestrator({
    clientId: 'teen-15-004',
    consent,
    escalator: new CrisisEscalator({ dataDir: tempDir, echo: false }),
    topologies,
    minor: true,
  });
  return { orchestrator, consent };
}

describe('the topology registry', () => {
  it('knows the four topologies', () => {
    expect(TOPOLOGY_IDS).toEqual([
      'direct-1on1',
      'middleman',
      'family-channel',
      'peer-avatar',
    ]);
  });

  it('builds all four', () => {
    const { orchestrator } = build();
    for (const id of TOPOLOGY_IDS) {
      expect(orchestrator.topology(id), id).toBeDefined();
    }
  });
});

describe('routing across the four topologies', () => {
  it('routes a message through every topology', () => {
    const { orchestrator, consent } = build();
    consent.grant('teen-15-004', 'ai-conversation', '面谈与记录');
    consent.grant('teen-15-004', 'worker-review', '社工审改候选回复');
    consent.grant('teen-15-004', 'family-involvement', '家属参与支持', {
      subject: 'client',
    });
    consent.grant('teen-15-004', 'family-involvement', '监护人同意', {
      subject: 'guardian',
    });

    const direct = orchestrator.route('direct-1on1', candidate('内容'));
    expect(direct.routed?.topologyId).toBe('direct-1on1');

    const middle = orchestrator.route('middleman', candidate('内容'));
    expect(middle.pending?.topologyId).toBe('middleman');

    const family = orchestrator.route('family-channel', candidate('内容'));
    expect(family.routed?.topologyId).toBe('family-channel');

    const avatar = orchestrator.route('peer-avatar', candidate('内容'));
    expect(avatar.routed?.topologyId).toBe('peer-avatar');
  });

  it('keeps the consent gate in front of every topology', () => {
    const { orchestrator, consent } = build();
    consent.grant('teen-15-004', 'ai-conversation', '面谈与记录');
    // The middleman needs its own consent, the family channel of a minor
    // needs two.
    expect(orchestrator.route('middleman', candidate('内容')).blocked).toContain('知情同意');
    expect(orchestrator.route('family-channel', candidate('内容')).blocked).toContain(
      '知情同意',
    );
    expect(orchestrator.route('direct-1on1', candidate('内容')).blocked).toBeUndefined();
  });

  it('refuses the family channel of a minor with only one consent', () => {
    const { orchestrator, consent } = build();
    consent.grant('teen-15-004', 'ai-conversation', '面谈与记录');
    consent.grant('teen-15-004', 'family-involvement', '监护人同意', {
      subject: 'guardian',
    });
    const outcome = orchestrator.route('family-channel', candidate('内容'));
    expect(outcome.blocked).toContain('案主本人同意');
    expect(outcome.routed).toBeUndefined();
  });

  it('escalates under every topology', () => {
    const { orchestrator, consent } = build();
    consent.grant('teen-15-004', 'ai-conversation', '面谈与记录');
    consent.grant('teen-15-004', 'worker-review', '社工审改候选回复');
    consent.grant('teen-15-004', 'family-involvement', '家属参与支持', {
      subject: 'client',
    });
    consent.grant('teen-15-004', 'family-involvement', '监护人同意', {
      subject: 'guardian',
    });

    const signals = [
      {
        level: 'crisis' as const,
        evidence: '我不想活了。',
        matchedTerms: ['不想活'],
        matchedBy: 'sentinel' as const,
      },
    ];

    for (const id of TOPOLOGY_IDS) {
      const outcome = orchestrator.route(id, candidate('内容'), signals, 'sentinel');
      expect(outcome.escalation, id).toBeDefined();
      expect(outcome.routed, id).toBeUndefined();
      expect(outcome.blocked, id).toContain('危机');
    }
    expect(orchestrator.escalator.records).toHaveLength(TOPOLOGY_IDS.length);
  });

  it('lets the peer-avatar topology stop its peer in a crisis', () => {
    const { orchestrator, consent } = build();
    consent.grant('teen-15-004', 'ai-conversation', '面谈与记录');
    const peer = orchestrator.topology('peer-avatar');
    orchestrator.route(
      'peer-avatar',
      candidate('内容'),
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
    expect(peer).toBeDefined();
    expect(
      (peer as unknown as { isStopped: boolean }).isStopped,
    ).toBe(true);
  });
});
