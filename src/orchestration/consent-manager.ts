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

/** The purposes a consent may cover. */
export type ConsentPurpose =
  | 'ai-conversation'
  | 'record-keeping'
  | 'school-cooperation'
  | 'family-involvement'
  | 'worker-review'
  | 'research';

/** One granted consent. */
export interface ConsentEntry {
  purpose: ConsentPurpose;
  /** ISO timestamp of the grant. */
  grantedAt: string;
  /** The scope of the grant — what the client agreed to. */
  scope: string;
  /** Whether the client may withdraw it again. Always true in M3. */
  revocable: boolean;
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
   */
  grant(
    clientId: string,
    purpose: ConsentPurpose,
    scope: string,
    options: { revocable?: boolean } = {},
  ): ConsentState {
    const state = this.state(clientId);
    state.entries = state.entries.filter((entry) => entry.purpose !== purpose);
    state.entries.push({
      purpose,
      grantedAt: new Date().toISOString(),
      scope,
      revocable: options.revocable ?? true,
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
   */
  verify(clientId: string, purpose: ConsentPurpose): boolean {
    const state = this.state(clientId);
    if (state.revoked.some((entry) => entry.purpose === purpose)) return false;
    return state.entries.some((entry) => entry.purpose === purpose);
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
