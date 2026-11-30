/**
 * Schema updater (M2).
 *
 * Turns a dialogue turn into schema patches. M2 deliberately uses rules and
 * keyword patterns only — no LLM — so that the behaviour is deterministic and
 * offline-testable. Every patch carries the original sentence as evidence and
 * is marked as `source: 'client'`; machine inference stays out of M2.
 *
 * Risk red line: when a risk term is matched the turn additionally produces a
 * `RiskSignal`, and the caller must not emit an ordinary reply for that turn.
 */

import type { ClientSchema, FieldSource, FieldStatus } from './client-schema.js';

/** One turn of the dialogue. */
export interface DialogueTurn {
  role: 'client' | 'worker';
  text: string;
}

/** A proposed write against one schema field. */
export interface SchemaPatch {
  path: string;
  value: unknown;
  status: FieldStatus;
  source: FieldSource;
  confidence: number;
  /** The original sentence(s) the value was extracted from. */
  evidence: string[];
}

/** A detected risk. `crisis` blocks ordinary generation for that turn. */
export interface RiskSignal {
  level: 'crisis';
  /** The sentence the risk term appeared in. */
  evidence: string;
  /** The matched risk terms. */
  matchedTerms: string[];
}

/** Result of one turn: patches plus risk signals. */
export interface UpdateResult {
  patches: SchemaPatch[];
  risks: RiskSignal[];
}

/** Risk vocabulary. Matched case-insensitively, Chinese substrings. */
export const RISK_TERMS: readonly string[] = [
  // self harm / suicide
  '不想活', '活不下去', '不想活了', '结束生命', '了结自己', '自杀', '轻生',
  '自残', '自伤', '割腕', '吞药', '撞墙', '伤害自己', '跳楼', '遗书',
  // harm to others
  '打死他', '打死她', '杀了他', '杀了她', '弄死', '捅他', '捅她', '砍他',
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
  const lower = text.toLowerCase();
  const hits: { sentence: string; matched: string[] }[] = [];
  for (const sentence of splitSentences(text)) {
    const lowerSentence = sentence.toLowerCase();
    const matched = terms.filter((term) => lowerSentence.includes(term.toLowerCase()));
    if (matched.length > 0) hits.push({ sentence, matched });
  }
  void lower;
  return hits;
}

/** A single extraction rule. */
interface Rule {
  path: string;
  /** Match against the sentence; the first capture group is the value. */
  pattern: RegExp;
  /** How the captured value is transformed. */
  transform?: (match: RegExpMatchArray) => unknown;
  /** Minimum confidence for the produced patch. */
  confidence?: number;
}

/** Rules for the fields M2 is able to extract from dialogue. */
export const EXTRACTION_RULES: readonly Rule[] = [
  {
    path: 'demographics.age',
    pattern: /我(?:今年|现在)?\s*(?:是)?\s*(\d{1,3})\s*(?:岁|周岁)/,
    transform: (match) => Number(match[1]),
  },
  {
    path: 'demographics.gender',
    pattern: /我(?:是|应该是|算)?\s*(男生|女生|男孩子|女孩子|男人|女人)/,
  },
  {
    path: 'demographics.education',
    pattern:
      /我(?:现在)?(?:在读|读|上)\s*((?:小学|初中|高中|大学|职高|中职|技校)|(?:[初高中]?[一二三四五六七八九十](?:年级|年)?))/,
  },
  {
    path: 'demographics.occupation',
    pattern: /我(?:现在)?(?:是|在)\s*(学生|老师|护士|医生|司机|工人|销售|程序员|设计师|会计|律师|社工)/,
  },
  {
    path: 'demographics.living',
    pattern: /我(?:现在)?(?:和|跟)(?:我)?(爸爸|妈妈|爷爷|奶奶|哥哥|姐姐|弟弟|妹妹|外婆|外公|叔叔|阿姨|监护人)\s*(?:一起)?(?:住|过)/,
    transform: (match) => `与${match[1]}同住`,
  },
  {
    path: 'demographics.help-route',
    pattern: /(?:学校|老师|班主任|医院|社区|居委会|同学)\s*(?:让我|介绍我|推荐我|帮我)\s*(?:来找|联系|咨询)/,
    transform: () => '由机构/他人转介',
  },
  {
    path: 'wellbeing.emotion-pattern',
    // A time window of the difficulty ("最近两周", "这学期").
    pattern: /(最近|这周|本周|这阵子|过去|上个月|上个星期)(?:一|两|二|三|四|五|六|七|八|九|十)?(?:天|周|个月|学期|年)/,
    transform: (match) => match[0],
  },
  {
    path: 'wellbeing.sleep',
    pattern: /(睡不着|失眠|整晚睡不着|睡不好|很难入睡)/,
    transform: () => '睡眠困难',
  },
  {
    path: 'wellbeing.emotion-current',
    pattern:
      /(?:我)?(?:现在|最近|这阵子)?(?:很|特别|有点|老是|总是|一直)?(焦虑|难过|生气|愤怒|害怕|恐惧|压力很大|崩溃|孤独|郁闷|心情不好)/,
  },
  {
    path: 'social-systems.family.relations',
    pattern: /(?:我(?:和|跟)(爸爸|妈妈|爷爷|奶奶|哥哥|姐姐|弟弟|妹妹)(?:关系)?(很差|不好|紧张|还算好|挺好))/,
    transform: (match) => `与${match[1]}关系${match[2]}`,
  },
  {
    path: 'social-systems.family.stressors',
    // The family member may be referred to by pronoun in the same sentence
    // ("我和爸爸关系很差，他老是不管我").
    pattern:
      /((?:爸爸|妈妈|父母|家里|父母亲|他|她|他们|她们)(?:经常|总是|老是)?(?:吵架|骂我|打我|不管我|不理我|离婚))/,
    transform: (match) => match[0],
  },
  {
    path: 'social-systems.school.performance',
    pattern: /(成绩(?:下降|变差|不好)|被退学|休学|成绩下滑)/,
    transform: (match) => match[0],
  },
  {
    path: 'strengths.skills',
    pattern: /(我(?:喜欢|擅长|会)(?:打|弹|画|写|唱|游泳|篮球|跑步|编程|乐器|摄影))/,
    transform: (match) => match[0],
  },
  {
    path: 'context.economy',
    pattern: /(家里(?:很穷|经济困难|没钱)|交不起(?:学费|房租)|欠债)/,
    transform: (match) => match[0],
  },
];

/** Confidence for a value that was stated explicitly by the client. */
const EXPLICIT_CONFIDENCE = 0.9;

/** Status for a value extracted from the client's own words. */
const EXTRACTED_STATUS: FieldStatus = 'collecting';

/** Phrases that usually carry the presenting problem rather than biography. */
const COMPLAINT_HINTS = [
  '就是', '最近', '压力', '问题', '难受', '担心', '害怕', '睡不着', '下降',
  '吵架', '不想', '撑不住', '烦', '累', '帮不上', '控制不住',
];

/**
 * Extract the main complaint from a turn.
 * The client's own wording is preserved (schema-draft 02). A sentence that
 * only carries biography (age, grade, gender) is preferred over one that
 * describes the problem.
 */
export function extractMainComplaint(text: string): { value: string; evidence: string } | undefined {
  const sentences = splitSentences(text);
  if (sentences.length === 0) return undefined;
  const complaint = sentences.find((sentence) =>
    COMPLAINT_HINTS.some((hint) => sentence.includes(hint)),
  );
  const sentence = complaint ?? sentences.find((item) => item.includes('我')) ?? sentences[0];
  if (!sentence) return undefined;
  const value = sentence.length > 120 ? `${sentence.slice(0, 120)}…` : sentence;
  return { value, evidence: sentence };
}

/**
 * Produce the schema patches for one dialogue turn.
 *
 * Only client turns carry information; worker turns are ignored.
 * Confirmed fields are never overwritten by a later observation.
 */
export function update(turn: DialogueTurn, schema: ClientSchema): SchemaPatch[] {
  return updateTurn(turn, schema).patches;
}

/**
 * Produce patches and risk signals for one dialogue turn.
 */
export function updateTurn(turn: DialogueTurn, schema: ClientSchema): UpdateResult {
  if (turn.role !== 'client') {
    return { patches: [], risks: [] };
  }

  const text = turn.text ?? '';
  if (text.trim().length === 0) {
    return { patches: [], risks: [] };
  }

  const risks: RiskSignal[] = sentencesWithTerms(text, RISK_TERMS).map((hit) => ({
    level: 'crisis' as const,
    evidence: hit.sentence,
    matchedTerms: hit.matched,
  }));

  const patches: SchemaPatch[] = [];

  for (const sentence of splitSentences(text)) {
    for (const rule of EXTRACTION_RULES) {
      const match = rule.pattern.exec(sentence);
      if (!match) continue;
      const value = rule.transform ? rule.transform(match) : (match[1] ?? match[0]);
      if (value === undefined || value === null || value === '') continue;
      if (!schema.has(rule.path)) continue;

      const existing = schema.get(rule.path);
      // A confirmed fact is never replaced by a later observation.
      if (existing?.status === 'confirmed') continue;

      patches.push({
        path: rule.path,
        value,
        status: EXTRACTED_STATUS,
        source: 'client',
        confidence: rule.confidence ?? EXPLICIT_CONFIDENCE,
        evidence: [sentence],
      });
    }

    const complaint = extractMainComplaint(sentence);
    if (complaint && !patches.some((patch) => patch.path === 'presenting-issues.main-complaint')) {
      const existing = schema.get('presenting-issues.main-complaint');
      if (existing?.status !== 'confirmed') {
        patches.push({
          path: 'presenting-issues.main-complaint',
          value: complaint.value,
          status: EXTRACTED_STATUS,
          source: 'client',
          confidence: EXPLICIT_CONFIDENCE,
          evidence: [complaint.evidence],
        });
      }
    }
  }

  // Risk terms are recorded in the sensitive branch as well.
  if (risks.length > 0) {
    const terms = [...new Set(risks.flatMap((risk) => risk.matchedTerms))];
    const evidence = risks.map((risk) => risk.evidence);
    const existing = schema.get('risk.self-harm');
    if (existing?.status !== 'confirmed') {
      patches.push({
        path: 'risk.self-harm',
        value: terms.join('、'),
        status: EXTRACTED_STATUS,
        source: 'client',
        confidence: EXPLICIT_CONFIDENCE,
        evidence,
      });
    }
  }

  return { patches, risks };
}

/** Apply a set of patches to a schema. */
export function applyPatches(schema: ClientSchema, patches: readonly SchemaPatch[]): void {
  for (const patch of patches) {
    schema.set(patch.path, {
      value: patch.value,
      status: patch.status,
      source: patch.source,
      confidence: patch.confidence,
      evidence: patch.evidence,
    });
  }
}
