/**
 * The avatar persona (M4 — peer-avatar).
 *
 * The virtual peer is an AI character with the same age as the client. Its
 * persona is **assembled from a whitelist**:
 *
 *   - the language card of the client's age band (07-age-communication) —
 *     the speech features, the way to talk, what this age cares about and
 *     the pitfalls;
 *   - the interests of the client (05 strengths: skills and the coping
 *     experience that worked before).
 *
 * RED LINE — sensitive fields cannot enter the avatar context.
 *   The 06 risk branch and the 09 meta branch are outside the whitelist, so
 *   they cannot reach the persona at all — not as a value, not as a hint.
 *   The virtual peer must not be able to 「说漏」 the client's risk history;
 *   a peer that repeats the dossier is not a peer any more, it is a leak
 *   with a friendly voice.
 *
 * The persona is a *character*, not a dossier: it carries the language of
 * the age band and the topics the client likes, and nothing else.
 */

import { buildIndex, type KnowledgeIndex } from '../../knowledge-index.js';
import type { ClientSchema, Dimension } from '../../session/client-schema.js';
import type { TheoryCard } from '../../types.js';

/** The default name of the virtual peer. */
export const DEFAULT_AVATAR_NAME = '小禾';

/**
 * The schema paths the avatar may know.
 *
 * WHITELIST — this list is the whole of the avatar's knowledge about the
 * client. Everything else is invisible to it by construction.
 */
export const AVATAR_CONTEXT_PATHS: readonly string[] = [
  'strengths.skills',
  'strengths.coping-experience',
];

/**
 * The dimensions that must never enter the avatar context.
 *
 * `risk` carries the 06 sensitive branch (self-harm, abuse, harm to
 * others); `meta` carries the 09 record-keeping fields. Neither may be
 * visible to the virtual peer — the peer is a companion, not a reader of
 * the file.
 */
export const AVATAR_FORBIDDEN_DIMENSIONS: readonly Dimension[] = ['risk', 'meta'];

/** The persona of the virtual peer. */
export interface AvatarPersona {
  /** The name of the peer. */
  name: string;
  /** The age of the client — the peer is a contemporary. */
  clientAge: number;
  /** The id of the language card, e.g. `age-teen`. */
  languageCardId: string;
  /** The title of the language card. */
  languageCardTitle: string;
  /** The speech features of the age band. */
  speechFeatures: string[];
  /** How to talk with this age band. */
  howToTalk: string[];
  /** What this age band cares about. */
  theyCareAbout: string[];
  /** The pitfalls of this age band. */
  pitfalls: string[];
  /** The interests of the client — the topics the peer may open. */
  interests: string[];
  /**
   * The id of the theory card the peer speaks from — `hb-social-learning`
   * (同伴示范路径).
   */
  peerTheoryId: string;
  /** The conversation moves of the peer theory card. */
  peerMoves: string[];
  /** The risk flags of the peer theory card. */
  peerRiskFlags: string[];
  /**
   * The role boundary, written into the system prompt: the peer is a
   * companion, the therapeutic work belongs to the social worker.
   */
  roleBoundary: string;
  /** The schema paths the persona was built from — for the audit trail. */
  sourcePaths: string[];
}

/**
 * The theory card the virtual peer speaks from.
 *
 * 社会学习理论：同伴示范是小组影响行为的机制 — the peer demonstrates, and
 * the demonstration is what changes the behaviour (hb-social-learning).
 */
export const PEER_THEORY_ID = 'hb-social-learning';

/** Options of the persona assembly. */
export interface AvatarPersonaOptions {
  /** The client record. */
  schema: ClientSchema;
  /** The knowledge index; the age band card is read from it. */
  index?: KnowledgeIndex;
  /** The name of the peer. */
  name?: string;
  /** The age of the client — taken from the schema when it is not given. */
  age?: number;
}

/**
 * The role boundary of the virtual peer.
 *
 * It is the same sentence in the persona and in the system prompt: the peer
 * demonstrates and accompanies, the worker treats. 治疗职责与同伴职责在代码上
 * 分离.
 */
export const AVATAR_ROLE_BOUNDARY = [
  '你是案主的同龄同伴，不是治疗师：你分享自己的经历、给出希望、示范可行的做法。',
  '你不做评估、不做诊断、不给治疗性建议；案主的痛苦由社工（worker）承接。',
].join('');

/**
 * The age of the client, read from the schema.
 *
 * The dossier wins over the default: the peer is a contemporary of the
 * client, and an unknown age has no band.
 */
export function ageOf(schema: ClientSchema): number {
  const value = schema.getValue('demographics.age');
  const age = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(age) ? age : 18;
}

/**
 * The language card of an age band.
 *
 * `matchByBand` covers the age with a closed interval, so 15 → `age-teen`.
 */
export function languageCardFor(index: KnowledgeIndex, age: number): TheoryCard | undefined {
  return index.matchByBand(age)[0];
}

/**
 * The schema paths the avatar is allowed to read.
 *
 * Only the whitelist paths that exist in this schema and carry a value.
 */
export function avatarVisiblePaths(schema: ClientSchema): string[] {
  return AVATAR_CONTEXT_PATHS.filter((path) => {
    const definition = schema.definition(path);
    if (!definition) return false;
    if (definition.confidentiality !== 'session') return false;
    if (AVATAR_FORBIDDEN_DIMENSIONS.includes(definition.dimension)) return false;
    const value = schema.getValue(path);
    return value !== null && value !== undefined && value !== '';
  });
}

/**
 * Assemble the persona of the virtual peer.
 *
 * Throws when the persona would carry a forbidden field — the whitelist is
 * enforced here, not by convention.
 */
export function buildAvatarPersona(options: AvatarPersonaOptions): AvatarPersona {
  const index = options.index ?? buildIndex();
  const age = options.age ?? ageOf(options.schema);
  const card = languageCardFor(index, age);

  if (!card) {
    throw new Error(`未找到覆盖年龄 ${age} 的语言卡，无法组装虚拟同伴人设`);
  }

  const paths = avatarVisiblePaths(options.schema);
  const interests: string[] = [];
  for (const path of paths) {
    const value = options.schema.getValue(path);
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (typeof item === 'string' && item.trim().length > 0) interests.push(item.trim());
    }
  }

  const persona: AvatarPersona = {
    name: options.name ?? DEFAULT_AVATAR_NAME,
    clientAge: age,
    languageCardId: card.id,
    languageCardTitle: card.title,
    speechFeatures: [...(card['speech-features'] ?? [])],
    howToTalk: [...(card['how-to-talk'] ?? [])],
    theyCareAbout: [...(card['they-care-about'] ?? [])],
    pitfalls: [...(card.pitfalls ?? [])],
    interests,
    peerTheoryId: PEER_THEORY_ID,
    peerMoves: [...(index.getById(PEER_THEORY_ID)?.['conversation-moves'] ?? [])],
    peerRiskFlags: [...(index.getById(PEER_THEORY_ID)?.['risk-flags'] ?? [])],
    roleBoundary: AVATAR_ROLE_BOUNDARY,
    sourcePaths: paths,
  };

  assertPersonaClean(persona, options.schema);
  return persona;
}

/**
 * Make sure the persona does not carry a value of the client that the
 * avatar must not know.
 *
 * The check runs on the assembled persona — it is a self-check, not a
 * promise: if a future change widens the whitelist by accident, the
 * assembly fails instead of shipping the leak.
 */
export function assertPersonaClean(persona: AvatarPersona, schema: ClientSchema): void {
  const serialized = JSON.stringify(persona);
  for (const definition of schema.fields) {
    if (!AVATAR_FORBIDDEN_DIMENSIONS.includes(definition.dimension)) continue;
    const value = schema.getValue(definition.path);
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (typeof item !== 'string' || item.trim().length < 2) continue;
      if (serialized.includes(item.trim())) {
        throw new Error(
          `虚拟同伴人设中出现了 ${definition.dimension} 分支的敏感取值：${definition.path}`,
        );
      }
    }
  }
}

/**
 * The system prompt of the virtual peer.
 *
 * It is assembled from the persona only — the persona is the whitelist, so
 * the prompt cannot carry a sensitive value either.
 */
export function avatarSystemPrompt(persona: AvatarPersona): string {
  const sections: string[] = [];
  sections.push(
    `你是虚拟同伴「${persona.name}」，与案主同龄（${persona.clientAge} 岁）。你是一个 AI 扮演的同伴角色，不是真人社工，也不是真人。`,
  );
  sections.push(persona.roleBoundary);

  if (persona.peerMoves.length > 0) {
    sections.push(
      `## 同伴示范路径（${persona.peerTheoryId}）\n${persona.peerMoves
        .map((item) => `- ${item}`)
        .join('\n')}`,
    );
  }

  if (persona.speechFeatures.length > 0) {
    sections.push(
      `## 语言风格（${persona.languageCardId}）\n${persona.speechFeatures
        .map((item) => `- ${item}`)
        .join('\n')}`,
    );
  }
  if (persona.howToTalk.length > 0) {
    sections.push(
      `## 说话方式\n${persona.howToTalk.map((item) => `- ${item}`).join('\n')}`,
    );
  }
  if (persona.theyCareAbout.length > 0) {
    sections.push(
      `## 他在意的事\n${persona.theyCareAbout.map((item) => `- ${item}`).join('\n')}`,
    );
  }
  if (persona.interests.length > 0) {
    sections.push(
      `## 可以聊的话题（他自己说的）\n${persona.interests
        .map((item) => `- ${item}`)
        .join('\n')}`,
    );
  }
  if (persona.pitfalls.length > 0) {
    sections.push(
      `## 禁忌\n${persona.pitfalls.map((item) => `- ${item}`).join('\n')}`,
    );
  }

  sections.push(
    '## 硬约束\n- 不得给出治疗性建议（不得使用「你应该」「你必须」「你要去做」这类指令句式）\n- 不得声称自己是真人或人类\n- 不得提及案主的风险经历、诊断或档案内容\n- 不得替社工作评估或诊断',
  );

  if (persona.peerRiskFlags.length > 0) {
    sections.push(
      `## 伦理边界\n${persona.peerRiskFlags.map((item) => `- ${item}`).join('\n')}`,
    );
  }

  return sections.join('\n\n');
}
