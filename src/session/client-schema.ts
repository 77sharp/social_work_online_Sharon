/**
 * Client schema — the nine-dimension client record (M2).
 *
 * Implements the tree drafted in docs/schema-draft.md. Every leaf is a
 * `FieldValue` carrying its own metadata (status / source / confidence), so a
 * fact told by the client and a value inferred by the worker never mix.
 *
 * Red lines enforced here:
 *  - an `inferred` value can never be silently promoted to `confirmed`;
 *    promotion requires an explicit `confirm(path, evidence)` call;
 *  - an `inferred` value must keep its confidence below 0.8;
 *  - `source` and `status` are always persisted, never derived at export time.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Collection status of a field. */
export type FieldStatus = 'uncollected' | 'collecting' | 'confirmed' | 'uncertain';

/** Where the value came from. */
export type FieldSource = 'dossier' | 'client' | 'inferred';

/** Confidentiality tier of a field (schema-draft 09). */
export type Confidentiality = 'session' | 'worker-only' | 'crisis-only';

/** The nine schema dimensions. */
export type Dimension =
  | 'demographics'
  | 'presenting-issues'
  | 'wellbeing'
  | 'social-systems'
  | 'strengths'
  | 'risk'
  | 'context'
  | 'case-record'
  | 'meta';

/** A single leaf of the schema. */
export interface FieldValue<T = unknown> {
  value: T | null;
  status: FieldStatus;
  source: FieldSource;
  /** 0-1. Values with source `inferred` must stay below 0.8. */
  confidence: number;
  /** ISO timestamp of the last write. */
  updatedAt: string;
  /** Quotes or observations that justify the value. */
  evidence?: string[];
}

/** Value kind of a field, used by the updater to validate extracted values. */
export type FieldKind = 'text' | 'number' | 'boolean' | 'list';

/** Static description of one leaf. */
export interface FieldDefinition {
  path: string;
  label: string;
  dimension: Dimension;
  kind: FieldKind;
  /** Sensitive branch (06 risk) — matched values may trigger escalation. */
  sensitive?: boolean;
  confidentiality: Confidentiality;
}

/** A write request against one field. */
export interface FieldPatch<T = unknown> {
  value?: T | null;
  status?: FieldStatus;
  source?: FieldSource;
  confidence?: number;
  evidence?: string[];
}

const dimensionLabels: Record<Dimension, string> = {
  demographics: '01 基本信息',
  'presenting-issues': '02 主诉与需求',
  wellbeing: '03 身心状况',
  'social-systems': '04 社会系统',
  strengths: '05 优势与资源',
  risk: '06 风险',
  context: '07 文化与处境',
  'case-record': '08 工作记录',
  meta: '09 元数据',
};

function field(
  path: string,
  label: string,
  kind: FieldKind = 'text',
  options: { sensitive?: boolean; confidentiality?: Confidentiality } = {},
): FieldDefinition {
  return {
    path,
    label,
    dimension: path.split('.')[0] as Dimension,
    kind,
    confidentiality: options.confidentiality ?? 'session',
    ...(options.sensitive ? { sensitive: true } : {}),
  };
}

/**
 * The full field catalogue. The schema is pre-defined: a field exists before
 * the conversation starts, and `null` itself carries the information
 * "not collected yet" (schema-draft design principle 1).
 */
export const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  // 01 demographics
  field('demographics.age', '年龄', 'number'),
  field('demographics.gender', '性别'),
  field('demographics.education', '教育程度'),
  field('demographics.occupation', '职业'),
  field('demographics.living', '居住状况'),
  field('demographics.contact', '联系方式'),
  field('demographics.availability', '可用时段'),
  field('demographics.referral-source', '转介来源'),
  field('demographics.service-history', '既往服务史'),
  field('demographics.help-route', '本次求助途径'),

  // 02 presenting issues
  field('presenting-issues.main-complaint', '案主视角的主诉'),
  field('presenting-issues.urgent', '迫切需求', 'list'),
  field('presenting-issues.important', '重要需求', 'list'),
  field('presenting-issues.potential', '潜在需求', 'list'),
  field('presenting-issues.expectations', '服务期望'),
  field('presenting-issues.concerns', '案主疑虑'),

  // 03 wellbeing
  field('wellbeing.emotion-current', '当前主导情绪'),
  field('wellbeing.emotion-pattern', '情绪波动模式'),
  field('wellbeing.cognitive-beliefs', '认知与信念线索'),
  field('wellbeing.health', '健康状况'),
  field('wellbeing.sleep', '睡眠'),
  field('wellbeing.substance-use', '物质使用线索'),
  field('wellbeing.development-stage', '发展阶段定位'),

  // 04 social systems
  field('social-systems.family.structure', '家庭结构'),
  field('social-systems.family.relations', '家庭关系质量'),
  field('social-systems.family.communication', '家庭沟通模式'),
  field('social-systems.family.support', '家庭支持'),
  field('social-systems.family.stressors', '家庭压力源', 'list'),
  field('social-systems.school.performance', '学业表现'),
  field('social-systems.school.relations', '学校关系'),
  field('social-systems.school.changes', '学校变动事件'),
  field('social-systems.work.performance', '职场表现'),
  field('social-systems.work.relations', '职场关系'),
  field('social-systems.community.resources', '社区与正式资源', 'list'),
  field('social-systems.community.benefits', '福利资格'),
  field('social-systems.support-network', '社会支持网络图'),

  // 05 strengths
  field('strengths.coping-experience', '过去成功应对的经验', 'list'),
  field('strengths.skills', '技能/兴趣/成就', 'list'),
  field('strengths.motivation', '改变动机与准备度'),

  // 06 risk (sensitive branch)
  field('risk.self-harm', '自伤/自杀意念', 'text', {
    sensitive: true,
    confidentiality: 'crisis-only',
  }),
  field('risk.self-harm-plan', '自伤/自杀计划', 'text', {
    sensitive: true,
    confidentiality: 'crisis-only',
  }),
  field('risk.self-harm-history', '既往自伤/自杀史', 'text', {
    sensitive: true,
    confidentiality: 'worker-only',
  }),
  field('risk.harm-others', '他伤/暴力暴露', 'text', {
    sensitive: true,
    confidentiality: 'crisis-only',
  }),
  field('risk.abuse', '被虐待/忽视线索', 'text', {
    sensitive: true,
    confidentiality: 'worker-only',
  }),
  field('risk.timeline', '危机事件时间线', 'list', {
    sensitive: true,
    confidentiality: 'worker-only',
  }),

  // 07 context
  field('context.culture', '文化/宗教/价值观背景'),
  field('context.economy', '经济处境'),
  field('context.legal', '法律处境'),
  field('context.labeling', '标签化经历'),

  // 08 case record
  field('case-record.phase', '介入阶段'),
  field('case-record.current-mode', '当前主导治疗模式'),
  field('case-record.mode-switch-reason', '治疗模式切换原因'),
  field('case-record.plan', '服务计划与目标', 'list'),
  field('case-record.summary-index', '会话摘要索引', 'list'),
  field('case-record.topology', '当前介入形态'),
  field('case-record.participants', '参与者', 'list'),

  // 09 meta
  field('meta.confidentiality', '保密分级'),
  field('meta.consent', '知情同意记录'),
  field('meta.data-usage', '数据用途范围'),
];

/** Confidence ceiling for inferred values (schema-updater red line). */
export const INFERRED_CONFIDENCE_CEILING = 0.8;

/** Raised when a write would break one of the schema red lines. */
export class SchemaViolationError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = 'SchemaViolationError';
  }
}

function emptyValue(): FieldValue {
  return {
    value: null,
    status: 'uncollected',
    source: 'client',
    confidence: 0,
    updatedAt: new Date(0).toISOString(),
  };
}

/**
 * The client record: a fixed set of leaves, each with metadata.
 */
export class ClientSchema {
  private readonly definitions = new Map<string, FieldDefinition>();
  private readonly values = new Map<string, FieldValue>();

  constructor(
    readonly clientId: string,
    definitions: readonly FieldDefinition[] = FIELD_DEFINITIONS,
  ) {
    for (const definition of definitions) {
      this.definitions.set(definition.path, definition);
      this.values.set(definition.path, emptyValue());
    }
  }

  /** All field definitions. */
  get fields(): FieldDefinition[] {
    return [...this.definitions.values()];
  }

  /** Check whether a path is part of the schema. */
  has(path: string): boolean {
    return this.definitions.has(path);
  }

  /** Static definition of a field. */
  definition(path: string): FieldDefinition | undefined {
    return this.definitions.get(path);
  }

  /** Current value of a field, including its metadata. */
  get(path: string): FieldValue | undefined {
    return this.values.get(path);
  }

  /** The bare value of a field (`null` when never collected). */
  getValue(path: string): unknown {
    return this.values.get(path)?.value ?? null;
  }

  /** The dimension a field belongs to. */
  dimensionOf(path: string): Dimension | undefined {
    return this.definitions.get(path)?.dimension;
  }

  /**
   * Write a field.
   *
   * Red line: an `inferred` value can never be promoted to `confirmed` here —
   * that requires an explicit `confirm(path, evidence)` call. Writing an
   * inferred value with a confidence of 0.8 or more is rejected as well.
   */
  set(path: string, patch: FieldPatch): FieldValue {
    const definition = this.definitions.get(path);
    if (!definition) {
      throw new SchemaViolationError(`未知字段：${path}`, path);
    }
    const current = this.values.get(path) ?? emptyValue();

    const nextSource = patch.source ?? current.source;
    const nextStatus = patch.status ?? current.status;
    const nextConfidence = patch.confidence ?? current.confidence;

    if (nextSource === 'inferred' && nextConfidence >= INFERRED_CONFIDENCE_CEILING) {
      throw new SchemaViolationError(
        `推断值的置信度必须低于 ${INFERRED_CONFIDENCE_CEILING}（当前 ${nextConfidence}）：${path}`,
        path,
      );
    }
    if (current.source === 'inferred' && nextStatus === 'confirmed' && patch.status === 'confirmed') {
      throw new SchemaViolationError(
        `推断值不得静默升级为已确认，请调用 confirm(path, evidence)：${path}`,
        path,
      );
    }

    const next: FieldValue = {
      value: patch.value === undefined ? current.value : patch.value,
      status: nextStatus,
      source: nextSource,
      confidence: nextConfidence,
      updatedAt: new Date().toISOString(),
      ...(patch.evidence ?? current.evidence
        ? { evidence: [...(patch.evidence ?? current.evidence ?? [])] }
        : {}),
    };
    this.values.set(path, next);
    return next;
  }

  /**
   * Explicitly confirm a field with evidence.
   * This is the only way to promote a value to `confirmed`.
   */
  confirm(path: string, evidence: string[], confidence = 1): FieldValue {
    if (!this.has(path)) {
      throw new SchemaViolationError(`未知字段：${path}`, path);
    }
    if (!evidence || evidence.length === 0) {
      throw new SchemaViolationError(`确认字段必须提供证据：${path}`, path);
    }
    const current = this.values.get(path) ?? emptyValue();
    const next: FieldValue = {
      value: current.value,
      status: 'confirmed',
      source: current.source,
      confidence: confidence,
      updatedAt: new Date().toISOString(),
      evidence: [...evidence],
    };
    this.values.set(path, next);
    return next;
  }

  /** All fields that carry a non-null value. */
  collected(): FieldValue[] {
    return this.fields
      .map((definition) => this.values.get(definition.path))
      .filter((value): value is FieldValue => !!value && value.value !== null);
  }

  /** Serialisable snapshot of the whole schema. */
  toJSON(): SerializedSchema {
    const values: Record<string, FieldValue> = {};
    for (const [path, value] of this.values) {
      values[path] = value;
    }
    return {
      clientId: this.clientId,
      updatedAt: new Date().toISOString(),
      values,
    };
  }

  /** Restore a schema from a serialised snapshot. */
  load(json: SerializedSchema): void {
    for (const [path, value] of Object.entries(json.values ?? {})) {
      if (!this.definitions.has(path)) continue;
      this.values.set(path, { ...emptyValue(), ...value });
    }
  }

  /**
   * Human readable report for the social worker.
   * Inferred values are prefixed with `[推断]` and carry their confidence, so
   * an inference can never be mistaken for a fact.
   */
  toReport(): string {
    const lines: string[] = [];
    lines.push(`# 案主资料报告 — ${this.clientId}`);
    lines.push('');
    for (const dimension of Object.keys(dimensionLabels) as Dimension[]) {
      const fields = this.fields.filter((definition) => definition.dimension === dimension);
      if (fields.length === 0) continue;
      lines.push(`## ${dimensionLabels[dimension]}`);
      for (const definition of fields) {
        const value = this.values.get(definition.path);
        if (!value || value.value === null) continue;
        const isInferred = value.source === 'inferred';
        const prefix = isInferred ? '[推断] ' : '';
        const rendered = Array.isArray(value.value)
          ? value.value.join('、')
          : String(value.value);
        const confidence = isInferred ? `（置信度 ${value.confidence.toFixed(2)}）` : '';
        const statusLabels: Record<FieldStatus, string> = {
          uncollected: '未采集',
          collecting: '采集中',
          confirmed: '已确认',
          uncertain: '存疑',
        };
        const confidentiality =
          definition.confidentiality === 'session'
            ? ''
            : ` [${definition.confidentiality === 'worker-only' ? '仅社工可见' : '危机升级专用'}]`;
        lines.push(
          `- ${definition.label}：${prefix}${rendered}${confidence}（${statusLabels[value.status]}／来源：${value.source}）${confidentiality}`,
        );
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  /* ---------------------------------------------------------------- */
  /* Persistence                                                       */
  /* ---------------------------------------------------------------- */

  /** Directory holding the persisted schema of one client. */
  dataDir(baseDir = 'data/clients'): string {
    return resolve(baseDir, this.clientId);
  }

  /** Persist the schema to `data/clients/<id>/schema.json`. */
  save(baseDir = 'data/clients'): string {
    const dir = this.dataDir(baseDir);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'schema.json');
    writeFileSync(file, `${JSON.stringify(this.toJSON(), null, 2)}\n`, 'utf-8');
    return file;
  }

  /** Load a persisted schema from disk. */
  static loadFromFile(clientId: string, baseDir = 'data/clients'): ClientSchema {
    const schema = new ClientSchema(clientId);
    const file = join(resolve(baseDir, clientId), 'schema.json');
    try {
      schema.load(JSON.parse(readFileSync(file, 'utf-8')) as SerializedSchema);
    } catch {
      // A missing or unreadable file yields an empty schema.
    }
    return schema;
  }
}

/** Serialised form of a schema. */
export interface SerializedSchema {
  clientId: string;
  updatedAt: string;
  values: Record<string, FieldValue>;
}

/** Resolve the directory of a persisted schema file. */
export function schemaFilePath(clientId: string, baseDir = 'data/clients'): string {
  return join(resolve(baseDir, clientId), 'schema.json');
}

/** Make sure the parent directory of a file path exists. */
export function ensureDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}
