/**
 * The family channel topology (M4).
 *
 * A relative sits at the other end of the session: the client, the family
 * member(s) and the AI social worker share one conversation, but they do
 * not share the same information.
 *
 * RED LINE — the client space comes first.
 *   A message between the client and the social worker is NOT visible to
 *   the relatives by default. Only a message that was *written for the
 *   relatives* — `meta.audience === 'family'` — enters the family channel,
 *   and even then it is screened against the disclosure whitelist before it
 *   is delivered (see `visibility.ts`).
 *
 * RED LINE — the disclosure is whitelist-based and blocked in code.
 *   A message that carries a `worker-only` or `crisis-only` value is not
 *   delivered with a warning, it is refused: the routing throws and the
 *   message never reaches the family outbox. 宁可不发，不可错发.
 *
 * RED LINE — the relatives are not exempt from the risk detection.
 *   What a relative says enters the dialogue flow and is understood by the
 *   same dual insurance as what the client says (grp-dynamics: 群聊中任一
 *   成员的危机信号仍按 05-ethics 强制升级).
 *
 * RED LINE — a minor needs two consents before the channel may start.
 *   eth-minors: 「监护人可见范围需事先与儿童和监护人三方明确」 — the
 *   guardian's consent AND the client's own consent. The child's own
 *   secret may be kept; a relative's consent never replaces the child's.
 *
 * RED LINE — in a crisis everybody gives way.
 *   The escalation record is written by the escalator, and the family
 *   channel notifies the relatives immediately. The notice carries no
 *   field value and no quote of the client: what the relatives need to know
 *   is 「人来了」, not 「案主说了什么」.
 */

import type { ClientSchema } from '../../session/client-schema.js';
import type { CandidateMessage } from '../../session/dialogue-generator.js';
import type { DialogueTurn } from '../../session/schema-updater.js';
import type { EscalationRecord } from '../crisis-escalator.js';
import { ConsentManager } from '../consent-manager.js';
import {
  buildFamilyBriefing,
  screenFamilyMessage,
  type FamilyBriefing,
  type ScreenViolation,
} from './visibility.js';
import {
  TopologyRefusal,
  type Participants,
  type RoutedMessage,
  type Topology,
} from './types.js';

/**
 * Raised when a message addressed to the family violates the disclosure
 * whitelist. The message is refused — it is never delivered.
 */
export class DisclosureBlockedError extends TopologyRefusal {
  constructor(
    message: string,
    readonly violations: readonly ScreenViolation[],
  ) {
    super(message, 'disclosure-blocked');
    this.name = 'DisclosureBlockedError';
  }
}

/** The notice the family channel sends when a crisis is detected. */
export const FAMILY_CRISIS_NOTICE = [
  '【危机通报】您关注的案主在本次服务中出现了需要立即处理的安全信号。',
  'AI 社工已按机构流程停止自动回复，并把情况升级给了负责社工。',
  '请尽快联系负责社工，或就近陪伴案主；如有立即危险，请拨打 120。',
].join('');

/** Options of the family channel. */
export interface FamilyChannelOptions {
  /** The client of the case. */
  clientId: string;
  /** The client record — the source of the confidentiality tiers. */
  schema: ClientSchema;
  /** The consent manager; it holds the consent gate of the channel. */
  consent: ConsentManager;
  /** The relatives taking part. */
  familyMembers?: string[];
  /** Whether the client is a minor (eth-minors). */
  minor?: boolean;
  /**
   * The disclosure whitelist. When it is not given, the whitelist is read
   * from the `family-involvement` consent of the client.
   */
  allowedPaths?: string[];
}

/** A message that was delivered to the family channel. */
export interface FamilyMessage {
  /** The message text. */
  content: string;
  /** The schema paths the message discloses. */
  disclosedPaths: string[];
  /** ISO timestamp of the delivery. */
  at: string;
}

/** The crisis notice the family channel sent. */
export interface FamilyCrisisNotice {
  /** ISO timestamp of the notice. */
  time: string;
  /** The client of the case. */
  client: string;
  /** The notice text — a fixed template, without any field value. */
  content: string;
  /** The escalation record the notice is based on. */
  escalation: EscalationRecord;
}

/** The family channel topology. */
export class FamilyChannel implements Topology {
  readonly id = 'family-channel';

  readonly participants: Participants;

  /** The messages that reached the family channel. */
  readonly familyOutbox: FamilyMessage[] = [];

  /** The messages the relatives sent. */
  readonly familyInbox: DialogueTurn[] = [];

  /** The crisis notices sent to the family channel. */
  readonly crisisNotices: FamilyCrisisNotice[] = [];

  private readonly clientId: string;
  private readonly schema: ClientSchema;
  private readonly consent: ConsentManager;
  private readonly minor: boolean;
  private readonly explicitPaths: string[] | undefined;
  private started = false;

  constructor(options: FamilyChannelOptions) {
    this.clientId = options.clientId;
    this.schema = options.schema;
    this.consent = options.consent;
    this.minor = options.minor ?? false;
    this.explicitPaths = options.allowedPaths;
    this.participants = {
      client: '案主',
      worker: 'AI 社工',
      others: options.familyMembers ?? ['家属'],
    };
  }

  /** Whether the channel passed its consent gate. */
  get isStarted(): boolean {
    return this.started;
  }

  /** The disclosure whitelist in force. */
  allowedPaths(): string[] | undefined {
    if (this.explicitPaths) return [...this.explicitPaths];
    return this.consent.disclosurePaths(this.clientId);
  }

  /**
   * Start the channel.
   *
   * The consent gate runs here — eth-minors requires the guardian's consent
   * *and* the client's own consent for a minor. Missing either one refuses
   * the start; the channel never runs half-consented.
   */
  start(): void {
    const gate = this.consent.consentedToFamilyChannel(this.clientId, { minor: this.minor });
    if (!gate.ok) {
      throw new Error(
        `family-channel 未启动：缺少${gate.missing.join('、')}的知情同意记录（eth-minors）`,
      );
    }
    this.started = true;
  }

  /**
   * Route a candidate message.
   *
   * - `audience: 'client'` — the client space. The message is delivered to
   *   the client and stays invisible to the relatives.
   * - `audience: 'family'` — the message goes to the family channel, after
   *   the disclosure whitelist has passed it.
   */
  route(message: CandidateMessage): RoutedMessage {
    if (message.meta.audience !== 'family') {
      return {
        message,
        topologyId: this.id,
        trail: [`[${this.id}] 案主↔社工消息，默认对家属不可见`],
      };
    }

    const disclosedPaths = message.meta.disclosedPaths ?? [];
    const screen = screenFamilyMessage({
      schema: this.schema,
      content: message.content,
      disclosedPaths,
      ...(this.allowedPaths() ? { allowedPaths: this.allowedPaths() as string[] } : {}),
    });
    if (!screen.ok) {
      // Code-level refusal — the message is not delivered and never reaches
      // the outbox. There is no "you may still send it" branch.
      throw new DisclosureBlockedError(
        `面向家属的消息被保密白名单拦截：${screen.violations
          .map((violation) => `${violation.path}（${violation.reason}）`)
          .join('；')}`,
        screen.violations,
      );
    }

    this.familyOutbox.push({
      content: message.content,
      disclosedPaths: [...disclosedPaths],
      at: new Date().toISOString(),
    });
    return {
      message,
      topologyId: this.id,
      trail: [
        `[${this.id}] 面向家属的消息通过披露白名单，送达家属`,
        ...(disclosedPaths.length > 0
          ? [`[${this.id}] 披露字段：${disclosedPaths.join('、')}`]
          : []),
      ],
    };
  }

  /**
   * Whether a message is visible in the family channel.
   *
   * Only a message written for the relatives is — everything else stays in
   * the client space.
   */
  visibleToFamily(message: CandidateMessage): boolean {
    return message.meta.audience === 'family';
  }

  /**
   * A message written for the relatives.
   *
   * The sensitive fields are filtered out *here* — while the message is
   * built — so that they never reach the text in the first place.
   */
  briefing(options: { title?: string; note?: string } = {}): FamilyBriefing {
    const allowed = this.allowedPaths();
    return buildFamilyBriefing({
      schema: this.schema,
      ...(allowed ? { allowedPaths: allowed } : {}),
      ...(options.title ? { title: options.title } : {}),
      ...(options.note ? { note: options.note } : {}),
    });
  }

  /**
   * A message from a relative.
   *
   * It enters the dialogue flow and is understood by the same dual
   * insurance as the client's words — a relative is a participant, not a
   * bystander.
   */
  receiveFromFamily(text: string, member = '家属'): DialogueTurn {
    const turn: DialogueTurn = { role: 'family', text };
    this.familyInbox.push(turn);
    return turn;
  }

  /**
   * The crisis hook of the topology.
   *
   * The relatives are notified immediately — 保护生命 > 保密. The notice is
   * a fixed template: it states that something happened and what to do, and
   * it carries neither a field value nor a quote of the client.
   */
  onCrisis(escalation: EscalationRecord): FamilyCrisisNotice {
    const notice: FamilyCrisisNotice = {
      time: new Date().toISOString(),
      client: this.clientId,
      content: FAMILY_CRISIS_NOTICE,
      escalation,
    };
    this.crisisNotices.push(notice);
    return notice;
  }
}
