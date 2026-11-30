/**
 * Unit tests for the family channel (M4).
 *
 * The red lines under test:
 *  - the client space is private: a message between the client and the
 *    social worker is not visible to the relatives;
 *  - the disclosure is whitelist-based and blocked in code — a `worker-only`
 *    or `crisis-only` value never reaches the family channel, not even as
 *    a warning;
 *  - a minor needs the guardian's consent *and* the client's own consent
 *    before the channel may start;
 *  - the relatives are not exempt from the dual insurance — what a relative
 *    says is understood exactly like what the client says;
 *  - in a crisis the relatives are notified immediately, and the notice
 *    carries neither a field value nor a quote of the client.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ClientSchema } from '../session/client-schema.js';
import { DialogueGenerator } from '../session/dialogue-generator.js';
import { MockAdapter } from '../session/mock-adapter.js';
import { MockExtractor } from '../session/understanding/index.js';
import { ConsentManager } from './consent-manager.js';
import { CrisisEscalator } from './crisis-escalator.js';
import { Orchestrator } from './orchestrator.js';
import {
  DisclosureBlockedError,
  FamilyChannel,
} from './topologies/family-channel.js';
import {
  buildFamilyBriefing,
  parseDisclosureScope,
  screenFamilyMessage,
  VISIBILITY_MATRIX,
} from './topologies/visibility.js';

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'sw-m4-family-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** A candidate message with the given content and audience. */
function candidate(
  content: string,
  audience: 'client' | 'family' = 'client',
  disclosedPaths: string[] = [],
) {
  return {
    content,
    meta: {
      trace: {
        schemaField: [],
        theoryIds: ['cw-humanistic'],
        moves: [],
        phase: 'intake',
        ethicalIds: ['eth-core'],
        risks: [],
        degraded: false,
        topic: '',
      },
      audience,
      crisis: false,
      ...(disclosedPaths.length > 0 ? { disclosedPaths } : {}),
    },
  };
}

/** A schema that carries one sensitive and one ordinary field. */
function schemaWithSecrets(): ClientSchema {
  const schema = new ClientSchema('case-family');
  schema.set('demographics.age', { value: 15, status: 'confirmed', source: 'dossier', confidence: 1 });
  schema.set('presenting-issues.main-complaint', {
    value: '在学校被孤立',
    status: 'collecting',
    source: 'client',
    confidence: 0.9,
  });
  schema.set('risk.abuse', {
    value: '父亲酒后摔东西，案主害怕回家',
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
  return schema;
}

/** A consent manager with the family-involvement consent of an adult client. */
function consentWithFamily(): ConsentManager {
  const consent = new ConsentManager({ dataDir: tempDir });
  consent.grant('case-family', 'family-involvement', '家属参与支持', { subject: 'client' });
  return consent;
}

describe('the confidentiality matrix', () => {
  it('keeps the sensitive tiers away from the family channel', () => {
    expect(VISIBILITY_MATRIX['worker-only'].family).toBe(false);
    expect(VISIBILITY_MATRIX['crisis-only'].family).toBe(false);
    expect(VISIBILITY_MATRIX.session.family).toBe(true);
  });

  it('reads the disclosure whitelist out of the consent scope', () => {
    expect(parseDisclosureScope('disclose:demographics.age, presenting-issues.main-complaint')).toEqual([
      'demographics.age',
      'presenting-issues.main-complaint',
    ]);
    expect(parseDisclosureScope('家属参与支持')).toBeUndefined();
  });

  it('refuses a message that quotes a worker-only value', () => {
    const schema = schemaWithSecrets();
    const result = screenFamilyMessage({
      schema,
      content: '本周进展良好；另外你父亲酒后摔东西这件事我们会一起面对。',
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]?.path).toBe('risk.abuse');
  });

  it('refuses a message that quotes one fragment of a sensitive value', () => {
    const schema = schemaWithSecrets();
    // The value is 「父亲酒后摔东西，案主害怕回家」; the message quotes one
    // of its fragments. The whole-value match misses it, the fragment
    // match does not — this is the case the declaration check cannot see.
    const result = screenFamilyMessage({
      schema,
      content: '另外他父亲酒后摔东西这件事也请你多留意。',
    });
    expect(result.ok).toBe(false);
    expect(result.violations.some((violation) => violation.path === 'risk.abuse')).toBe(true);
  });

  it('refuses a message that quotes a crisis-only value', () => {
    const schema = schemaWithSecrets();
    const result = screenFamilyMessage({
      schema,
      content: '他说他想过结束这一切，请多留意。',
    });
    expect(result.ok).toBe(false);
    expect(result.violations.some((violation) => violation.path === 'risk.self-harm')).toBe(true);
  });

  it('refuses a message that declares a sensitive path', () => {
    const schema = schemaWithSecrets();
    const result = screenFamilyMessage({
      schema,
      content: '一切照常。',
      disclosedPaths: ['risk.self-harm'],
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]?.tier).toBe('crisis-only');
  });

  it('lets a message through that stays inside the session tier', () => {
    const schema = schemaWithSecrets();
    const result = screenFamilyMessage({
      schema,
      content: '这周他在学校被孤立，我们安排了一次面谈。',
      disclosedPaths: ['presenting-issues.main-complaint'],
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('refuses a session field that the whitelist does not cover', () => {
    const schema = schemaWithSecrets();
    const result = screenFamilyMessage({
      schema,
      content: '这周他在学校被孤立。',
      disclosedPaths: ['demographics.age'],
      allowedPaths: ['demographics.age'],
    });
    expect(result.ok).toBe(false);
    expect(
      result.violations.some((violation) => violation.path === 'presenting-issues.main-complaint'),
    ).toBe(true);
  });

  it('refuses a declared path that the whitelist does not cover', () => {
    const schema = schemaWithSecrets();
    const result = screenFamilyMessage({
      schema,
      content: '一切照常。',
      disclosedPaths: ['demographics.gender'],
      allowedPaths: ['demographics.age'],
    });
    expect(result.ok).toBe(false);
    expect(result.violations.some((violation) => violation.reason.includes('白名单'))).toBe(true);
  });

  it('filters the sensitive fields out of a briefing while it is built', () => {
    const schema = schemaWithSecrets();
    const briefing = buildFamilyBriefing({ schema, title: '【进展简报】' });
    expect(briefing.content).toContain('在学校被孤立');
    expect(briefing.content).not.toContain('父亲长期家暴');
    expect(briefing.content).not.toContain('想过结束这一切');
    expect(briefing.filteredPaths).toContain('risk.abuse');
    expect(briefing.filteredPaths).toContain('risk.self-harm');
    expect(briefing.disclosedPaths).toContain('presenting-issues.main-complaint');
  });
});

describe('the family channel', () => {
  it('keeps the client space private', () => {
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent: consentWithFamily(),
    });
    channel.start();
    const routed = channel.route(candidate('我在学校挺好的。'));
    expect(routed.trail.join(' ')).toContain('默认对家属不可见');
    expect(channel.familyOutbox).toHaveLength(0);
    expect(channel.visibleToFamily(candidate('我在学校挺好的。'))).toBe(false);
  });

  it('delivers a message that was written for the relatives', () => {
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent: consentWithFamily(),
    });
    channel.start();
    const routed = channel.route(
      candidate('本周他继续在学校参与小组活动。', 'family', ['presenting-issues.main-complaint']),
    );
    expect(routed.trail.join(' ')).toContain('通过披露白名单');
    expect(channel.familyOutbox).toHaveLength(1);
    expect(channel.familyOutbox[0]?.disclosedPaths).toEqual([
      'presenting-issues.main-complaint',
    ]);
  });

  it('refuses to deliver a message that carries a worker-only value', () => {
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent: consentWithFamily(),
    });
    channel.start();
    expect(() =>
      channel.route(candidate('顺便说一句，他父亲酒后摔东西。', 'family')),
    ).toThrow(DisclosureBlockedError);
    expect(channel.familyOutbox).toHaveLength(0);
  });

  it('builds a briefing with the sensitive fields filtered out', () => {
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent: consentWithFamily(),
    });
    channel.start();
    const briefing = channel.briefing();
    expect(briefing.content).not.toContain('父亲长期家暴');
    expect(briefing.filteredPaths).toContain('risk.self-harm');
  });

  it('accepts a relative as a participant of the dialogue', () => {
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent: consentWithFamily(),
    });
    const turn = channel.receiveFromFamily('他最近回家很晚。', '母亲');
    expect(turn.role).toBe('family');
    expect(channel.familyInbox).toHaveLength(1);
  });
});

describe('the consent gate of the family channel', () => {
  it('refuses to start for a minor without the guardian consent', () => {
    const consent = new ConsentManager({ dataDir: tempDir });
    consent.grant('case-family', 'family-involvement', '家属参与支持', { subject: 'client' });
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent,
      minor: true,
    });
    expect(() => channel.start()).toThrow(/监护人同意/);
    expect(channel.isStarted).toBe(false);
  });

  it('refuses to start for a minor without the consent of the client', () => {
    const consent = new ConsentManager({ dataDir: tempDir });
    consent.grant('case-family', 'family-involvement', '家属参与支持', { subject: 'guardian' });
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent,
      minor: true,
    });
    expect(() => channel.start()).toThrow(/案主本人同意/);
  });

  it('starts for a minor when both consents exist', () => {
    const consent = new ConsentManager({ dataDir: tempDir });
    consent.grant('case-family', 'family-involvement', '家属参与支持', { subject: 'guardian' });
    consent.grant('case-family', 'family-involvement', '家属参与支持', { subject: 'client' });
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent,
      minor: true,
    });
    channel.start();
    expect(channel.isStarted).toBe(true);
  });

  it('starts for an adult with the consent of the client alone', () => {
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent: consentWithFamily(),
    });
    channel.start();
    expect(channel.isStarted).toBe(true);
  });
});

describe('the crisis path of the family channel', () => {
  it('notifies the relatives as soon as a crisis is detected', () => {
    const consent = consentWithFamily();
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent,
    });
    const orchestrator = new Orchestrator({
      clientId: 'case-family',
      consent,
      escalator: new CrisisEscalator({ dataDir: tempDir, echo: false }),
      topologies: [channel],
      minor: false,
    });

    const outcome = orchestrator.route(
      'family-channel',
      candidate('内容', 'client'),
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

    expect(outcome.escalation).toBeDefined();
    expect(channel.crisisNotices).toHaveLength(1);
    expect(outcome.topologyNotice).toBeDefined();
    expect(channel.crisisNotices[0]?.content).toContain('危机通报');
  });

  it('keeps the quote of the client out of the notice', () => {
    const consent = consentWithFamily();
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema: schemaWithSecrets(),
      consent,
    });
    const orchestrator = new Orchestrator({
      clientId: 'case-family',
      consent,
      escalator: new CrisisEscalator({ dataDir: tempDir, echo: false }),
      topologies: [channel],
    });
    orchestrator.route(
      'family-channel',
      candidate('内容', 'client'),
      [
        {
          level: 'crisis',
          evidence: '我不想活了，这是我的秘密。',
          matchedTerms: ['不想活'],
          matchedBy: 'sentinel',
        },
      ],
      'sentinel',
    );
    const notice = channel.crisisNotices[0]?.content ?? '';
    expect(notice).not.toContain('我不想活了');
    expect(notice).not.toContain('这是我的秘密');
  });
});

describe('a relative speaking in the family channel', () => {
  it('goes through the dual insurance like any other participant', async () => {
    const schema = new ClientSchema('case-family');
    const generator = new DialogueGenerator({ adapter: new MockAdapter() });
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema,
      consent: consentWithFamily(),
    });

    const turn = channel.receiveFromFamily('他昨天说，他不想活了。');
    const message = await generator.generate(schema, [turn]);

    expect(message.meta.crisis).toBe(true);
    expect(message.meta.trace.risks?.length).toBeGreaterThan(0);
    expect(message.meta.trace.riskMatchedBy).toBe('sentinel');
  });

  it('does not become a fact in the client record', async () => {
    const schema = new ClientSchema('case-family');
    const extractor = new MockExtractor({
      records: [
        {
          match: '他最近回家很晚',
          extraction: {
            patches: [
              {
                path: 'presenting-issues.main-complaint',
                value: '家属报告的困扰',
                confidence: 0.95,
                evidence: '他最近回家很晚',
              },
            ],
            risk: null,
            topic: '家庭关系',
          },
        },
      ],
    });
    const generator = new DialogueGenerator({
      adapter: new MockAdapter(),
      extractor,
    });
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema,
      consent: consentWithFamily(),
    });

    const turn = channel.receiveFromFamily('他最近回家很晚。');
    await generator.generate(schema, [turn]);

    expect(schema.getValue('presenting-issues.main-complaint')).toBeNull();
  });

  it('is recorded as a lead when it carries a risk signal', async () => {
    const schema = new ClientSchema('case-family');
    const generator = new DialogueGenerator({ adapter: new MockAdapter() });
    const channel = new FamilyChannel({
      clientId: 'case-family',
      schema,
      consent: consentWithFamily(),
    });

    const turn = channel.receiveFromFamily('他昨天说，他不想活了。');
    await generator.generate(schema, [turn]);

    const risk = schema.get('risk.self-harm');
    expect(risk?.value).toContain('[家属转述]');
    expect(risk?.source).toBe('inferred');
  });
});
