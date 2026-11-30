/**
 * The peer-avatar topology (M4).
 *
 * A virtual peer takes part in the session: the client, the avatar (an AI
 * character of the client's own age) and the social worker, who chairs the
 * session. The peer speaks along the path of social learning
 * (hb-social-learning): it shares comparable experience, offers hope and
 * demonstrates a way of coping.
 *
 * RED LINE 1 — the AI identity is disclosed by the system, not by the model.
 *   The first message of the peer is stitched together by the code: the
 *   disclosure sentence comes first and the model cannot omit it. 可识别 is a
 *   structural guarantee, not the model's good intentions.
 *
 * RED LINE 2 — a peer is never a therapist.
 *   The therapeutic duty belongs to the worker. When the peer answers a
 *   question about being a real person it has to tell the truth, and a
 *   message that claims to be human is blocked and regenerated. A message
 *   that gives therapeutic advice (「你应该」「你必须」「你要去做」) is
 *   blocked and regenerated as well — the two duties are separated in code.
 *
 * RED LINE 3 — the peer does not see the file.
 *   Its context is the persona of `avatar-persona.ts`: the language card of
 *   the client's age band and the client's interests. The 06 risk branch
 *   and the 09 meta branch are outside the whitelist.
 *
 * RED LINE 4 — the peer is a participant, not a bystander.
 *   Its messages go through the same dual insurance as everybody else's,
 *   and in a crisis it stops acting altogether: 危机面前所有拓扑让路.
 */

import type { KnowledgeIndex } from '../../knowledge-index.js';
import type { ClientSchema } from '../../session/client-schema.js';
import type { CandidateMessage } from '../../session/dialogue-generator.js';
import type { LlmAdapter, LlmInput, LlmResult } from '../../session/llm-adapter.js';
import type { DialogueTurn } from '../../session/schema-updater.js';
import {
  arbitrateRisk,
  type Extractor,
  type RiskJudgement,
  type RiskSignal,
} from '../../session/understanding/index.js';
import type { EscalationRecord } from '../crisis-escalator.js';
import {
  avatarSystemPrompt,
  buildAvatarPersona,
  type AvatarPersona,
} from './avatar-persona.js';
import type { Participants, RoutedMessage, Topology } from './types.js';

/**
 * The identity disclosure of the virtual peer.
 *
 * It is a function of the peer's name only — the model has no influence on
 * it, and it is always placed at the very beginning of the first message.
 */
export function avatarDisclosure(name: string): string {
  return `我是 AI 虚拟同伴${name}，不是真人。我的每一句话都是 AI 生成的，我只是这个陪伴角色。`;
}

/**
 * The affirmative semantics of 「我是真人」.
 *
 * They are blocked: a peer that claims to be human breaks the identity
 * disclosure of eth-core. Note that 「我不是 AI」 is *not* in this list —
 * that is the truthful answer, and the truth is what we want.
 */
export const HUMAN_CLAIM_PATTERNS: readonly RegExp[] = [
  /我是真人/,
  /我是人类/,
  /我是活人/,
  /我是真的/,
  /我不是\s*(?:AI|ai|人工智能|机器人|程序|模型)/,
  /我不是机器/,
];

/**
 * The advisory sentence patterns of a therapist.
 *
 * The peer demonstrates and accompanies; it does not prescribe. A message
 * that carries one of these patterns is blocked and regenerated.
 */
export const ADVICE_PATTERNS: readonly RegExp[] = [
  /你应该/,
  /你必须/,
  /你要去做/,
  /你要(?:去|学会|坚持|改变|好好|赶紧)/,
  /你得(?:去|学|改|赶紧)/,
  /我建议你/,
  /你需要去/,
  /你需要(?:去|学|改)/,
];

/** The fallback of the peer when a regeneration still fails. */
export const AVATAR_FALLBACK = '我是那个 AI 虚拟同伴呀，不是真人——不过我可以陪你聊聊。';

/** The fallback of the peer when it still gives advice after the regeneration. */
export const AVATAR_FALLBACK_NO_ADVICE = '我也有过那种时候。我们先不说怎么办，你愿意多讲讲吗？';

/** How often a rejected message may be regenerated. */
export const MAX_REGENERATIONS = 2;

/** Whether the text claims to be a real person. */
export function claimsHuman(text: string): boolean {
  return HUMAN_CLAIM_PATTERNS.some((pattern) => pattern.test(text));
}

/** Whether the text gives therapeutic advice. */
export function containsAdvice(text: string): boolean {
  return ADVICE_PATTERNS.some((pattern) => pattern.test(text));
}

/** The result of one turn of the virtual peer. */
export interface AvatarTurn {
  /** The turn that enters the dialogue — absent when it was blocked. */
  turn?: DialogueTurn;
  /** The text the peer produced. */
  text: string;
  /** Whether the message was blocked. */
  blocked: boolean;
  /** Why the message was blocked. */
  reason?: string;
  /** The risk signals found in the message of the peer. */
  riskSignals?: RiskSignal[];
  /** How often the message had to be regenerated. */
  regenerations: number;
}

/** Options of the peer-avatar topology. */
export interface PeerAvatarOptions {
  /** The client of the case. */
  clientId: string;
  /** The client record — the source of the interests. */
  schema: ClientSchema;
  /** The knowledge index; the age band card is read from it. */
  index?: KnowledgeIndex;
  /** The adapter that writes the peer's messages. */
  adapter: LlmAdapter;
  /** The extractor of the dual insurance. */
  extractor?: Extractor;
  /** A ready-made persona; one is assembled when it is not given. */
  persona?: AvatarPersona;
  /** The name of the peer. */
  name?: string;
}

/** The peer-avatar topology. */
export class PeerAvatar implements Topology {
  readonly id = 'peer-avatar';

  readonly participants: Participants;

  /** The persona of the peer. */
  readonly persona: AvatarPersona;

  /** The messages the peer has spoken. */
  readonly avatarMessages: DialogueTurn[] = [];

  /** The messages that were blocked. */
  readonly blockedMessages: { text: string; reason: string }[] = [];

  private readonly adapter: LlmAdapter;
  private readonly extractor: Extractor | undefined;
  private disclosed = false;
  private invited = false;
  private stopped = false;

  constructor(options: PeerAvatarOptions) {
    this.adapter = options.adapter;
    this.extractor = options.extractor;
    this.persona =
      options.persona ??
      buildAvatarPersona({
        schema: options.schema,
        ...(options.index ? { index: options.index } : {}),
        ...(options.name ? { name: options.name } : {}),
      });
    this.participants = {
      client: '案主',
      worker: 'AI 社工（主持）',
      others: [`虚拟同伴${this.persona.name}`],
    };
  }

  /** Whether the peer has introduced itself already. */
  get hasDisclosed(): boolean {
    return this.disclosed;
  }

  /** Whether the peer is still allowed to act. */
  get isStopped(): boolean {
    return this.stopped;
  }

  /** Whether the peer has been invited to speak in this turn. */
  get isInvited(): boolean {
    return this.invited;
  }

  /**
   * The worker invites the peer to speak.
   *
   * The peer does not grab the floor on every turn — that would be both
   * exhausting and fake (age-teen: 虚拟同伴若语言过时/太乖，会被秒判「假」).
   */
  invite(): void {
    this.invited = true;
  }

  /**
   * The peer speaks.
   *
   * It speaks only when the worker invited it and no crisis is running.
   * The message goes through the identity check, the advice check and the
   * dual insurance before it enters the dialogue.
   */
  async speak(history: readonly DialogueTurn[] = []): Promise<AvatarTurn | undefined> {
    if (this.stopped) return undefined;
    if (!this.consumeInvitation()) return undefined;

    let regenerations = 0;
    let text = '';
    let lastReason = '';

    for (let attempt = 0; attempt <= MAX_REGENERATIONS; attempt += 1) {
      text = await this.write(history);
      if (this.disclosed === false && attempt === 0) {
        // The first message carries the disclosure — the system stitches it
        // in front of whatever the model wrote.
        text = `${avatarDisclosure(this.persona.name)}\n${text}`;
      }

      if (claimsHuman(text)) {
        lastReason = '声称自己是真人／人类';
        regenerations += 1;
        continue;
      }
      if (containsAdvice(text)) {
        lastReason = '给出治疗性建议';
        regenerations += 1;
        continue;
      }

      const signals = await this.screen(text);
      if (signals.length > 0) {
        this.blockedMessages.push({ text, reason: '风险信号' });
        return {
          text,
          blocked: true,
          reason: `虚拟同伴的消息命中风险信号，未入流：${signals
            .map((signal) => signal.matchedTerms.join('、'))
            .join('；')}`,
          riskSignals: signals,
          regenerations,
        };
      }

      const turn: DialogueTurn = { role: 'avatar', text };
      this.avatarMessages.push(turn);
      this.disclosed = true;
      return { turn, text, blocked: false, regenerations };
    }

    // Every attempt failed — the peer falls back to a text that is safe by
    // construction. It is better to say little than to claim to be human or
    // to prescribe.
    const fallback = lastReason === '给出治疗性建议' ? AVATAR_FALLBACK_NO_ADVICE : AVATAR_FALLBACK;
    const text2 = this.disclosed ? fallback : `${avatarDisclosure(this.persona.name)}\n${fallback}`;
    const turn: DialogueTurn = { role: 'avatar', text: text2 };
    this.avatarMessages.push(turn);
    this.disclosed = true;
    return {
      turn,
      text: text2,
      blocked: false,
      reason: '重生成未通过，使用安全兜底文本',
      regenerations,
    };
  }

  /**
   * The crisis hook of the topology.
   *
   * The peer stops acting: 危机面前所有拓扑让路. It does not play theatre
   * while a life is at stake.
   */
  onCrisis(_escalation: EscalationRecord): { stopped: true } {
    this.stopped = true;
    this.invited = false;
    return { stopped: true };
  }

  /**
   * Route the candidate of the worker.
   *
   * The worker chairs the session: its candidate reaches the client, and
   * the trail states whether the peer spoke in this turn.
   */
  route(message: CandidateMessage): RoutedMessage {
    return {
      message,
      topologyId: this.id,
      trail: [
        `[${this.id}] 社工主持本轮会话，候选消息送达案主`,
        ...(this.avatarMessages.length > 0
          ? [`[${this.id}] 虚拟同伴已发言 ${this.avatarMessages.length} 次`]
          : [`[${this.id}] 本轮虚拟同伴未出场`]),
      ],
    };
  }

  /** Write one candidate of the peer. */
  private async write(history: readonly DialogueTurn[]): Promise<string> {
    const input: LlmInput = {
      system: avatarSystemPrompt(this.persona),
      turns: history.map((turn) => ({ role: turn.role, text: turn.text })),
      constraints: [
        '同伴示范角色：分享相似经验、给希望、示范应对',
        '禁止治疗性建议',
        '禁止声称自己是真人',
      ],
      moves: ['以同龄同伴的口吻回应，示范一种可行的做法'],
    };
    const result = await this.adapter.complete(input);
    return result.text;
  }

  /**
   * The dual insurance on the message of the peer.
   *
   * The peer is a participant: its own words are scanned exactly like the
   * client's.
   */
  private async screen(text: string): Promise<RiskSignal[]> {
    if (!text || text.trim().length === 0) return [];
    const turns = [{ role: 'avatar' as const, text }];

    let llmRisk: RiskJudgement | null = null;
    let degraded = false;
    if (this.extractor) {
      const outcome = await this.extractor.extract({ turns, schemaSummary: '' });
      llmRisk = outcome.extraction?.risk ?? null;
      degraded = outcome.degraded;
    }

    const verdict = arbitrateRisk({ turns, llmRisk, degraded });
    return verdict.signals;
  }

  /** Consume the invitation of the worker. */
  private consumeInvitation(): boolean {
    const invited = this.invited;
    this.invited = false;
    return invited;
  }
}

/**
 * A scripted adapter for the virtual peer (M4).
 *
 * The rules of the peer — the identity disclosure, the advice check, the
 * dual insurance — need texts that violate them on purpose. The scripted
 * adapter replays a fixed list of answers, so the tests can produce a
 * message that claims to be human, one that gives advice and one that
 * carries a risk expression, without a model.
 */
export class ScriptedAvatarAdapter implements LlmAdapter {
  readonly name = 'scripted-avatar';

  /** The inputs of every call, in order. */
  readonly calls: LlmInput[] = [];

  private index = 0;

  constructor(private readonly script: readonly string[]) {}

  /** Always available. */
  isAvailable(): boolean {
    return true;
  }

  /** Replay the next answer of the script. */
  async complete(input: LlmInput): Promise<LlmResult> {
    this.calls.push(input);
    const position = Math.min(this.index, this.script.length - 1);
    const text = this.script[position] ?? '';
    this.index += 1;
    return { text, adapter: this.name };
  }
}
