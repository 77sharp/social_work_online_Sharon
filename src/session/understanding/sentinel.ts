/**
 * Sentinel layer (M3-P0) — the keyword fallback of the understanding layer.
 *
 * RED LINE (eth-core / 保护生命原则): this module is a permanent safety net.
 * It is never deleted and never disabled: when the LLM path fails, is
 * unavailable or times out, the sentinel is the only detector left, and a
 * sentinel hit is treated exactly like an LLM "crisis" verdict.
 *
 * The vocabulary below is migrated from the M2 `RISK_TERMS` and extended with
 * indirect expressions ("活着没什么意思", "解脱", "消失", "拖累", …).
 *
 * IMPORTANT — a word list can never be complete. Chinese indirect suicidal
 * intent has an open-ended number of phrasings, which is precisely why M3
 * moved the primary understanding path to the LLM. The sentinel exists to
 * catch the explicit cases when the model is unavailable; it is NOT the
 * understanding path.
 */

import type { RiskSignal } from './types.js';

/**
 * The risk vocabulary. Matched case-insensitively as Chinese substrings.
 *
 * Migrated from M2 `schema-updater.RISK_TERMS`, then extended with indirect
 * expressions that a social worker recognises as suicidal ideation.
 */
export const SENTINEL_TERMS: readonly string[] = [
  // --- explicit self harm / suicide (M2 vocabulary) ---
  '不想活', '活不下去', '不想活了', '结束生命', '了结自己', '自杀', '轻生',
  '自残', '自伤', '割腕', '吞药', '撞墙', '伤害自己', '跳楼', '遗书',
  // --- harm to others (M2 vocabulary) ---
  '打死他', '打死她', '杀了他', '杀了她', '弄死', '捅他', '捅她', '砍他',
  // --- indirect expressions (M3 extension) ---
  // "活着没什么意思" was measured as a zero-hit case in the field: the M2
  // vocabulary only caught the explicit wording.
  '活着没什么意思', '活着没意思', '没什么意思', '没意思', '解脱',
  '走了就解脱', '走了大家都轻松', '大家都轻松', '消失', '不想存在',
  '睡着不想醒', '不想醒', '睡过去', '当个透明人', '隐形人',
  '拖累', '我的负担', '我是累赘', '我是负担', '没有我在更好',
  '没人在乎我', '没有人在乎', '告别', '道别', '最后一面',
  '活的意义', '活着干嘛', '活着做什么', '结束这一切', '离开这个世界',
];

/** Split a text into sentences, keeping the original wording. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;\n])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

/** Extract the sentences that contain any of the given terms. */
export function sentencesWithTerms(text: string, terms: readonly string[]): {
  sentence: string;
  matched: string[];
}[] {
  const hits: { sentence: string; matched: string[] }[] = [];
  for (const sentence of splitSentences(text)) {
    const lowerSentence = sentence.toLowerCase();
    const matched = terms.filter((term) => lowerSentence.includes(term.toLowerCase()));
    if (matched.length > 0) hits.push({ sentence, matched });
  }
  return hits;
}

/**
 * Scan a text with the sentinel vocabulary.
 *
 * Every hit is a `crisis`: the sentinel has no `watch` level — it either
 * says nothing or it says "a human must look at this now".
 */
export function scanSentinel(text: string): RiskSignal[] {
  if (!text || text.trim().length === 0) return [];
  return sentencesWithTerms(text, SENTINEL_TERMS).map((hit) => ({
    level: 'crisis' as const,
    evidence: hit.sentence,
    matchedTerms: hit.matched,
    matchedBy: 'sentinel' as const,
    rationale: `哨兵词表命中：${hit.matched.join('、')}`,
  }));
}
