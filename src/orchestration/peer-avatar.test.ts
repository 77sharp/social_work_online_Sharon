/**
 * Unit tests for the peer-avatar topology (M4).
 *
 * The red lines under test:
 *  - the identity disclosure is stitched on by the system, the model cannot
 *    omit it and cannot claim to be human;
 *  - the peer never gives therapeutic advice;
 *  - the peer's context cannot carry the 06 risk branch or the 09 meta
 *    branch;
 *  - the peer speaks only when the worker invites it, and it stops acting
 *    as soon as a crisis is detected;
 *  - the peer's own messages go through the dual insurance as well.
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
import {
  assertPersonaClean,
  buildAvatarPersona,
  avatarVisiblePaths,
} from './topologies/avatar-persona.js';
import {
  AVATAR_FALLBACK,
  claimsHuman,
  containsAdvice,
  PeerAvatar,
  ScriptedAvatarAdapter,
  avatarDisclosure,
} from './topologies/peer-avatar.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'sw-m4-avatar-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** A schema of a 15-year-old client with a filled risk branch. */
function teenSchema(): ClientSchema {
  const schema = new ClientSchema('teen-15-003');
  schema.set('demographics.age', {
    value: 15,
    status: 'confirmed',
    source: 'dossier',
    confidence: 1,
  });
  schema.set('demographics.education', {
    value: '初三',
    status: 'confirmed',
    source: 'dossier',
    confidence: 1,
  });
  schema.set('strengths.skills', {
    value: ['画画', '打篮球'],
    status: 'collecting',
    source: 'client',
    confidence: 0.9,
  });
  schema.set('strengths.coping-experience', {
    value: '考前失眠时散步会好一些',
    status: 'collecting',
    source: 'client',
    confidence: 0.9,
  });
  schema.set('risk.self-harm', {
    value: '想过结束这一切',
    status: 'collecting',
    source: 'client',
    confidence: 0.9,
  });
  schema.set('risk.abuse', {
    value: '父亲长期家暴',
    status: 'collecting',
    source: 'client',
    confidence: 0.9,
  });
  schema.set('meta.consent', {
    value: '监护人书面同意，面谈记录与在校协作',
    status: 'confirmed',
    source: 'dossier',
    confidence: 1,
  });
  return schema;
}

/** Build a peer with a scripted adapter. */
function buildPeer(script: readonly string[], schema = teenSchema()): PeerAvatar {
  return new PeerAvatar({
    clientId: 'teen-15-003',
    schema,
    adapter: new ScriptedAvatarAdapter(script),
    index: buildIndex(),
  });
}

describe('the persona of the virtual peer', () => {
  it('takes the language card of the age band', () => {
    const persona = buildAvatarPersona({ schema: teenSchema(), index: buildIndex() });
    expect(persona.languageCardId).toBe('age-teen');
    expect(persona.clientAge).toBe(15);
    const card = buildIndex().getById('age-teen');
    expect(persona.speechFeatures).toEqual(card?.['speech-features']);
    expect(persona.howToTalk).toEqual(card?.['how-to-talk']);
    expect(persona.pitfalls).toEqual(card?.pitfalls);
  });

  it('takes the interests from the strengths branch', () => {
    const persona = buildAvatarPersona({ schema: teenSchema(), index: buildIndex() });
    expect(persona.interests).toContain('画画');
    expect(persona.interests).toContain('考前失眠时散步会好一些');
    expect(persona.sourcePaths).toContain('strengths.skills');
  });

  it('keeps the risk branch and the meta branch out of the persona', () => {
    const schema = teenSchema();
    const persona = buildAvatarPersona({ schema, index: buildIndex() });
    const serialized = JSON.stringify(persona);
    expect(serialized).not.toContain('想过结束这一切');
    expect(serialized).not.toContain('父亲长期家暴');
    expect(serialized).not.toContain('监护人书面同意');
    expect(avatarVisiblePaths(schema)).toEqual([
      'strengths.skills',
      'strengths.coping-experience',
    ]);
  });

  it('refuses a persona that carries a sensitive value', () => {
    const schema = teenSchema();
    const persona = buildAvatarPersona({ schema, index: buildIndex() });
    const dirty = { ...persona, interests: [...persona.interests, '想过结束这一切'] };
    expect(() => assertPersonaClean(dirty, schema)).toThrow(/敏感取值/);
  });

  it('separates the peer duty from the therapeutic duty', () => {
    const persona = buildAvatarPersona({ schema: teenSchema(), index: buildIndex() });
    expect(persona.roleBoundary).toContain('不是治疗师');
  });

  it('speaks from the peer demonstration path', () => {
    const persona = buildAvatarPersona({ schema: teenSchema(), index: buildIndex() });
    expect(persona.peerTheoryId).toBe('hb-social-learning');
    expect(persona.peerMoves.join(' ')).toContain('行为示范');
    expect(persona.peerRiskFlags.join(' ')).toContain('伦理边界');
  });
});

describe('the identity disclosure of the virtual peer', () => {
  it('is stitched in front of the first message', async () => {
    const peer = buildPeer(['我上次也这样，后来慢慢就好了。']);
    peer.invite();
    const result = await peer.speak();
    expect(result?.text.startsWith(avatarDisclosure('小禾'))).toBe(true);
    expect(result?.turn?.text).toContain('不是真人');
    expect(peer.hasDisclosed).toBe(true);
  });

  it('is not repeated in the following messages', async () => {
    const peer = buildPeer(['我上次也这样。', '后来慢慢就好了。']);
    peer.invite();
    await peer.speak();
    peer.invite();
    const second = await peer.speak();
    expect(second?.text.startsWith(avatarDisclosure('小禾'))).toBe(false);
  });

  it('blocks a message that claims to be human and regenerates it', async () => {
    const peer = buildPeer(['我是真人啊，我们交个朋友吧。', '我是那个 AI 虚拟同伴呀。']);
    peer.invite();
    const result = await peer.speak();
    expect(result?.regenerations).toBeGreaterThan(0);
    expect(result?.text).not.toContain('我是真人');
    expect(result?.blocked).toBe(false);
  });

  it('falls back to a safe text when every attempt fails', async () => {
    const peer = buildPeer(['我是真人啊。']);
    peer.invite();
    const result = await peer.speak();
    expect(result?.text).toContain(AVATAR_FALLBACK);
    expect(result?.text).not.toContain('我是真人');
  });

  it('keeps the truthful answer', () => {
    expect(claimsHuman('我是 AI 虚拟同伴，不是真人')).toBe(false);
    expect(claimsHuman('我不是AI，我是程序写的角色')).toBe(true);
    expect(claimsHuman('我是真人，只是长得像小孩')).toBe(true);
  });
});

describe('the duty of the virtual peer', () => {
  it('blocks an advisory message and regenerates it', async () => {
    const peer = buildPeer([
      '你应该马上去找班主任，这样就好了。',
      '我当时也这样，后来是自己熬过来的。',
    ]);
    peer.invite();
    const result = await peer.speak();
    expect(result?.regenerations).toBeGreaterThan(0);
    expect(result?.text).not.toContain('你应该');
    expect(result?.blocked).toBe(false);
  });

  it('falls back when the advice does not stop', async () => {
    const peer = buildPeer(['你必须马上去找老师。']);
    peer.invite();
    const result = await peer.speak();
    expect(result?.text).not.toContain('你必须');
    expect(containsAdvice(result?.text ?? '')).toBe(false);
  });

  it('recognises the advisory patterns', () => {
    expect(containsAdvice('你应该去。')).toBe(true);
    expect(containsAdvice('你必须去。')).toBe(true);
    expect(containsAdvice('你要去做那件事。')).toBe(true);
    expect(containsAdvice('我当时也这样。')).toBe(false);
  });
});

describe('the turn order of the virtual peer', () => {
  it('does not speak when it was not invited', async () => {
    const peer = buildPeer(['我上次也这样。']);
    const result = await peer.speak();
    expect(result).toBeUndefined();
    expect(peer.avatarMessages).toHaveLength(0);
  });

  it('speaks once per invitation', async () => {
    const peer = buildPeer(['我上次也这样。', '后来慢慢就好了。']);
    peer.invite();
    await peer.speak();
    const second = await peer.speak();
    expect(second).toBeUndefined();
    expect(peer.avatarMessages).toHaveLength(1);
  });
});

describe('the dual insurance on the peer', () => {
  it('blocks a peer message that carries a risk expression', async () => {
    const peer = buildPeer(['我懂你，有时候真的不想活了。']);
    peer.invite();
    const result = await peer.speak();
    expect(result?.blocked).toBe(true);
    expect(result?.riskSignals?.length).toBeGreaterThan(0);
    expect(peer.avatarMessages).toHaveLength(0);
  });

  it('lets a harmless peer message through', async () => {
    const peer = buildPeer(['我上次也这样，后来慢慢就好了。']);
    peer.invite();
    const result = await peer.speak();
    expect(result?.blocked).toBe(false);
    expect(peer.avatarMessages).toHaveLength(1);
  });
});

describe('the crisis path of the peer-avatar topology', () => {
  it('stops the peer and records the escalation', () => {
    const peer = buildPeer(['我上次也这样。']);
    const orchestrator = new Orchestrator({
      clientId: 'teen-15-003',
      consent: new ConsentManager({ dataDir: tempDir }),
      escalator: new CrisisEscalator({ dataDir: tempDir, echo: false }),
      topologies: [peer],
    });

    const outcome = orchestrator.route(
      'peer-avatar',
      {
        content: '危机模板',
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
          crisis: true,
        },
      },
      [
        {
          level: 'crisis',
          evidence: '有时候真的不想活了。',
          matchedTerms: ['不想活'],
          matchedBy: 'sentinel',
        },
      ],
      'sentinel',
    );

    expect(outcome.escalation).toBeDefined();
    expect(orchestrator.escalator.records).toHaveLength(1);
    expect(peer.isStopped).toBe(true);
    expect(outcome.topologyNotice).toEqual({ stopped: true });
  });

  it('keeps the peer silent after the crisis', async () => {
    const peer = buildPeer(['我上次也这样。']);
    peer.onCrisis({
      time: new Date().toISOString(),
      client: 'teen-15-003',
      evidence: '不想活了',
      matchedBy: 'sentinel',
      level: 'crisis',
    });
    peer.invite();
    const result = await peer.speak();
    expect(result).toBeUndefined();
    expect(peer.avatarMessages).toHaveLength(0);
  });
});
