/**
 * Consent manager (M3-P1).
 *
 * Informed consent in the AI social worker is not a one-off signature — it
 * is continuous and it is re-given whenever the setup of the session
 * changes (eth-informed-consent: 「知情同意的持续性(非一次签名)」).
 *
 * What is recorded:
 *   - the AI identity disclosure (AI 必须保持可识别的 AI 身份);
 *   - the purposes the data may be used for;
 *   - the visibility scope (who can see what);
 *   - the exit mechanism (how the client withdraws);
 *   - the re-consent on every topology change.
 *
 * RED LINE — a topology may only start with a consent record.
 *   `verify(purpose)` refuses a topology that has no matching consent, so
 *   the middleman topology cannot be switched on without the client's
 *   agreement to the social worker's review.
 *
 * RED LINE — a revocation stops the routing.
 *   After `revoke()`, new messages are interrupted and the worker is told;
 *   the data that was already collected falls into the "worker only" tier.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseDisclosureScope } from './topologies/visibility.js';

/** The purposes a consent may cover. */
export type ConsentPurpose =
  | 'ai-conversation'
  | 'record-keeping'
  | 'school-cooperation'
  | 'family-involvement'
  | 'worker-review'
  | 'research';

/**
 * Who gave the consent (M4).
 *
 * The family channel of a minor needs *two* consents: one from the
 * guardian and one from the client themselves — eth-minors:
 * 「监护人可见范围需事先与儿童和监护人三方明确」. A consent without a
 * subject cannot be attributed to either of them, so it does not count.
 */
export type ConsentSubject = 'client' | 'guardian' | 'both';

/** One granted consent. */
export interface ConsentEntry {
  purpose: ConsentPurpose;
  /** ISO timestamp of the grant. */
  grantedAt: string;
  /** The scope of the grant — what the client agreed to. */
  scope: string;
  /** Whether the client may withdraw it again. Always true in M3. */
  revocable: boolean;
  /** Who gave this consent. M4 defaults to the client themselves. */
  subject: ConsentSubject;
}

/** The consent state of one client. */
export interface ConsentState {
  clientId: string;
  updatedAt: string;
  /** The AI identity disclosure the client received. */
  aiDisclosure: string;
  /** The purposes that were granted. */
  entries: ConsentEntry[];
  /** The purposes that were withdrawn. */
  revoked: { purpose: ConsentPurpose; revokedAt: string }[];
  /** How the client can withdraw. */
  exitMechanism: string;
}

/** The default AI identity disclosure. */
export const AI_DISCLOSURE = [
  '你正在与一个社会工作 AI 助手对话，不是真人社工。',
  '你的发言会被记录，用于案主资料的整理与服务跟进；记录内容对社工可见。',
  '你可以随时要求停止使用这些记录，或要求社工更正其中的错误。',
].join('');

/** The default exit mechanism. */
export const EXIT_MECHANISM = '随时对社工说"我不同意继续记录"，或要求社工删除已有记录。';

/** Options of the consent manager. */
export interface ConsentManagerOptions {
  /** The base directory of the persisted consent files. */
  dataDir?: string;
}

/** The consent manager. */
export class ConsentManager {
  private readonly dataDir: string;
  private readonly states = new Map<string, ConsentState>();

  constructor(options: ConsentManagerOptions = {}) {
    this.dataDir = resolve(options.dataDir ?? 'data/clients');
  }

  /** The path of the consent file of one client. */
  filePath(clientId: string): string {
    return join(this.dataDir, clientId, 'consent.json');
  }

  /** The consent state of one client. */
  state(clientId: string): ConsentState {
    const existing = this.states.get(clientId);
    if (existing) return existing;
    const fresh: ConsentState = {
      clientId,
      updatedAt: new Date().toISOString(),
      aiDisclosure: AI_DISCLOSURE,
      entries: [],
      revoked: [],
      exitMechanism: EXIT_MECHANISM,
    };
    this.states.set(clientId, fresh);
    return fresh;
  }

  /**
   * Record a consent.
   *
   * A re-grant of an already granted purpose replaces the old entry — the
   * consent is continuous, not a one-off signature.
   *
   * M4: the replacement is keyed by purpose *and* subject, so that the
   * guardian's consent and the client's own consent can coexist — a minor
   * needs both, and the second grant must not erase the first.
   */
  grant(
    clientId: string,
    purpose: ConsentPurpose,
    scope: string,
    options: { revocable?: boolean; subject?: ConsentSubject } = {},
  ): ConsentState {
    const subject: ConsentSubject = options.subject ?? 'client';
    const state = this.state(clientId);
    state.entries = state.entries.filter(
      (entry) => !(entry.purpose === purpose && entry.subject === subject),
    );
    state.entries.push({
      purpose,
      grantedAt: new Date().toISOString(),
      scope,
      revocable: options.revocable ?? true,
      subject,
    });
    state.revoked = state.revoked.filter((entry) => entry.purpose !== purpose);
    state.updatedAt = new Date().toISOString();
    this.persist(state);
    return state;
  }

  /**
   * Check whether a purpose is covered by a valid consent.
   *
   * A revoked purpose never verifies, even if it was granted before.
   *
   * M4: when a subject is given, the consent must have been given by that
   * subject (`both` matches either).
   */
  verify(clientId: string, purpose: ConsentPurpose, subject?: ConsentSubject): boolean {
    const state = this.state(clientId);
    if (state.revoked.some((entry) => entry.purpose === purpose)) return false;
    return state.entries.some(
      (entry) =>
        entry.purpose === purpose &&
        (subject === undefined || entry.subject === subject || entry.subject === 'both'),
    );
  }

  /**
   * Withdraw a consent.
   *
   * After the revocation the data of the case falls into the "worker only"
   * tier and the routing is interrupted.
   */
  revoke(clientId: string, purpose: ConsentPurpose): ConsentState {
    const state = this.state(clientId);
    state.entries = state.entries.filter((entry) => entry.purpose !== purpose);
    if (!state.revoked.some((entry) => entry.purpose === purpose)) {
      state.revoked.push({ purpose, revokedAt: new Date().toISOString() });
    }
    state.updatedAt = new Date().toISOString();
    this.persist(state);
    return state;
  }

  /**
   * The visibility tier of the data of one client.
   *
   * After a revocation the data is no longer shared; only the social worker
   * may still see it.
   */
  visibilityTier(clientId: string): 'shared' | 'worker-only' {
    const state = this.state(clientId);
    const revokedAny = state.revoked.length > 0;
    return revokedAny ? 'worker-only' : 'shared';
  }

  /**
   * Whether the client has agreed to the given topology.
   *
   * The middleman topology needs the `worker-review` consent; every other
   * topology needs the `ai-conversation` consent.
   */
  consentedToTopology(clientId: string, topologyId: string): boolean {
    if (topologyId === 'middleman') return this.verify(clientId, 'worker-review');
    return this.verify(clientId, 'ai-conversation');
  }

  /**
   * The consent gate of the family channel (M4).
   *
   * eth-minors: 「监护人可见范围需事先与儿童和监护人三方明确」.
   * A minor needs *two* consents to start a family channel:
   *
   *   - the guardian's consent, and
   *   - the client's own consent — the child's own secret may be kept,
   *     and a relative's consent is never a substitute for it.
   *
   * An adult client needs their own consent only.
   */
  consentedToFamilyChannel(
    clientId: string,
    options: { minor: boolean },
  ): { ok: boolean; missing: string[] } {
    const missing: string[] = [];
    if (!this.verify(clientId, 'family-involvement', 'client')) {
      missing.push('案主本人同意');
    }
    if (options.minor && !this.verify(clientId, 'family-involvement', 'guardian')) {
      missing.push('监护人同意');
    }
    return { ok: missing.length === 0, missing };
  }

  /**
   * The disclosure whitelist of the family channel (M4).
   *
   * It comes from the `family-involvement` consent — but only from the
   * consent the *client* gave: a guardian's consent allows a relative to
   * take part in the session, it does not authorise the disclosure of the
   * client's private information.
   *
   * `undefined` means "no itemised whitelist was agreed" — the session-level
   * fields are then visible, the sensitive ones never.
   */
  disclosurePaths(clientId: string): string[] | undefined {
    const state = this.state(clientId);
    const paths = state.entries
      .filter((entry) => entry.purpose === 'family-involvement' && entry.subject !== 'guardian')
      .flatMap((entry) => parseDisclosureScope(entry.scope) ?? []);
    return paths.length > 0 ? [...new Set(paths)] : undefined;
  }

  /** Persist the consent state. */
  persist(state: ConsentState): string {
    const file = this.filePath(state.clientId);
    mkdirSync(join(this.dataDir, state.clientId), { recursive: true });
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf-8');
    return file;
  }

  /** Load a persisted consent state. */
  load(clientId: string): ConsentState {
    try {
      const raw = readFileSync(this.filePath(clientId), 'utf-8');
      const parsed = JSON.parse(raw) as ConsentState;
      this.states.set(clientId, parsed);
      return parsed;
    } catch {
      return this.state(clientId);
    }
  }
}
