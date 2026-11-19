/**
 * Knowledge layer linter (M1).
 *
 * Validates every card in `knowledge/` against the rules KF001-KF007.
 * Violations are written to stderr as `file:line: RULE_ID message` and the
 * process exits with code 1 so the check can be used in CI.
 *
 * Scope note: the linter only reports on the knowledge base. It never
 * rewrites card content — the only automatic fix is CRLF -> LF (KF007),
 * which does not change any semantic content.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  listMarkdownFiles,
  resolveKnowledgeDir,
  splitFrontmatter,
  toTheoryCard,
  type ParsedDocument,
} from './knowledge-index.js';
import {
  CATEGORY_PREFIXES,
  LEVELS,
  REQUIRED_FIELDS,
  isCategory,
  type Category,
  type TheoryCard,
} from './types.js';

/* ------------------------------------------------------------------ */
/* Finding model                                                      */
/* ------------------------------------------------------------------ */

/** Severity of a lint result. `error` blocks the build, `note` is advisory. */
export type LintSeverity = 'error' | 'note';

/** One lint result. */
export interface LintFinding {
  /** Path relative to the repository root (POSIX separators). */
  file: string;
  /** 1-based line number. */
  line: number;
  /** Rule identifier, e.g. `KF004`. */
  rule: string;
  /** Human readable explanation. */
  message: string;
  severity: LintSeverity;
}

/** A registered forward reference to a card that is planned but not written. */
export interface KnownGap {
  /** Card that declares the dangling link. */
  from: string;
  /** The referenced-but-missing card id. */
  target: string;
  /** Why this gap is accepted for now. */
  reason: string;
}

/** Shape of `lint.config.json`. */
export interface LintConfig {
  knownGaps: KnownGap[];
}

/* ------------------------------------------------------------------ */
/* Repository helpers                                                 */
/* ------------------------------------------------------------------ */

/** Repository root (the directory that contains `package.json`). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Render a path relative to the repository root. */
export function toRepoRelative(filePath: string, base = REPO_ROOT): string {
  return relative(base, filePath).split(sep).join('/');
}

/* ------------------------------------------------------------------ */
/* Snapshot                                                            */
/* ------------------------------------------------------------------ */

/** Parsed state of a single card file. */
interface FileSnapshot {
  filePath: string;
  relativePath: string;
  text: string;
  parsed: ParsedDocument;
  card: TheoryCard | undefined;
  hasCrlf: boolean;
  isValidUtf8: boolean;
}

/** Read and parse every markdown file below `dir`. */
function snapshotDirectory(dir: string): FileSnapshot[] {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return listMarkdownFiles(dir).map((filePath) => {
    const buffer = readFileSync(filePath);
    let text = '';
    let isValidUtf8 = true;
    try {
      text = decoder.decode(buffer);
    } catch {
      isValidUtf8 = false;
      text = buffer.toString('utf-8');
    }
    const parsed = splitFrontmatter(text);
    const card = parsed.error ? undefined : toTheoryCard(parsed.frontmatter);
    return {
      filePath,
      relativePath: toDisplayPath(filePath, dir),
      text,
      parsed,
      card,
      hasCrlf: buffer.includes(0x0d),
      isValidUtf8,
    };
  });
}

/**
 * Path shown in findings: repository-relative for files inside the repo,
 * directory-relative otherwise (e.g. for temporary test fixtures).
 */
function toDisplayPath(filePath: string, dir: string): string {
  const repoRelative = relative(REPO_ROOT, filePath).split(sep).join('/');
  if (!repoRelative.startsWith('..')) return repoRelative;
  return relative(dir, filePath).split(sep).join('/');
}

/* ------------------------------------------------------------------ */
/* Rules                                                               */
/* ------------------------------------------------------------------ */

/** Line to blame for a frontmatter key (falls back to the file header). */
function lineOf(snapshot: FileSnapshot, key: string, fallback = 1): number {
  return snapshot.parsed.keyLines.get(key) ?? fallback;
}

/** Rule KF001 — frontmatter parses and carries the required fields. */
function checkKF001(snapshot: FileSnapshot): LintFinding[] {
  const findings: LintFinding[] = [];
  const { parsed, relativePath } = snapshot;

  if (parsed.error) {
    findings.push({
      file: relativePath,
      line: 1,
      rule: 'KF001',
      message: `frontmatter 不可解析：${parsed.error}`,
      severity: 'error',
    });
    return findings;
  }

  for (const field of REQUIRED_FIELDS) {
    const value = parsed.frontmatter[field];
    const missing =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '');
    if (missing) {
      findings.push({
        file: relativePath,
        line: lineOf(snapshot, field, parsed.frontmatterEndLine || 1),
        rule: 'KF001',
        message: `缺少必填字段 \`${field}\``,
        severity: 'error',
      });
    }
  }
  return findings;
}

/** Rule KF002 — id is globally unique and follows `<prefix>-<slug>`. */
function checkKF002(
  snapshot: FileSnapshot,
  idOccurrences: Map<string, FileSnapshot[]>,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const { card, relativePath } = snapshot;
  if (!card?.id) return findings;

  const occurrences = idOccurrences.get(card.id) ?? [];
  if (occurrences.length > 1) {
    const first = occurrences[0];
    const isFirst = first?.filePath === snapshot.filePath;
    if (!isFirst) {
      findings.push({
        file: relativePath,
        line: lineOf(snapshot, 'id'),
        rule: 'KF002',
        message: `id \`${card.id}\` 重复（首次出现于 ${first?.relativePath}:${lineOf(first!, 'id')}）`,
        severity: 'error',
      });
    }
  }

  if (!isCategory(card.category)) return findings; // KF003 reports the category

  const prefix = CATEGORY_PREFIXES[card.category];
  if (!card.id.startsWith(`${prefix}-`)) {
    findings.push({
      file: relativePath,
      line: lineOf(snapshot, 'id'),
      rule: 'KF002',
      message: `id \`${card.id}\` 不符合命名规则：category \`${card.category}\` 应使用前缀 \`${prefix}-\`（如 \`${prefix}-example\`）`,
      severity: 'error',
    });
    return findings;
  }

  const slug = card.id.slice(prefix.length + 1);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    findings.push({
      file: relativePath,
      line: lineOf(snapshot, 'id'),
      rule: 'KF002',
      message: `id \`${card.id}\` 的短名部分 \`${slug}\` 非法：应为小写字母/数字组成的 kebab-case`,
      severity: 'error',
    });
  }
  return findings;
}

/** Rule KF003 — category is one of the seven taxonomy categories. */
function checkKF003(snapshot: FileSnapshot): LintFinding[] {
  const { card, relativePath, parsed } = snapshot;
  if (!card) return [];
  if (isCategory(card.category)) return [];
  return [
    {
      file: relativePath,
      line: lineOf(snapshot, 'category', parsed.frontmatterEndLine || 1),
      rule: 'KF003',
      message: `category \`${String(card.category)}\` 非法：必须是 01-meta / 02-human-behavior / 03-casework-models / 04-group / 05-ethics / 06-process / 07-age-communication 之一`,
      severity: 'error',
    },
  ];
}

/**
 * Rule KF004 — 07 cards carry a valid `band` and no two bands strictly overlap.
 *
 * Overlap semantics: a band is the **closed** interval `[min, max]`. Two bands
 * overlap only when they share a range of positive length. Sharing a single
 * endpoint (e.g. `[13,18]` and `[18,35]`) is allowed, because the card titles
 * use inclusive natural-language ranges ("约13-18岁" / "约18-35岁") and a
 * boundary age must stay covered.
 */
function checkKF004(
  snapshots: FileSnapshot[],
): { findings: LintFinding[]; notes: LintFinding[] } {
  const findings: LintFinding[] = [];
  const notes: LintFinding[] = [];
  const ageCards = snapshots.filter(
    (snapshot) => snapshot.card?.category === '07-age-communication',
  );

  for (const snapshot of ageCards) {
    const card = snapshot.card;
    if (!card) continue;
    const rawBand = snapshot.parsed.frontmatter.band;
    if (rawBand === undefined || rawBand === null) {
      findings.push({
        file: snapshot.relativePath,
        line: lineOf(snapshot, 'id'),
        rule: 'KF004',
        message: `07 类卡片缺少 \`band: [min, max]\` 年龄区间`,
        severity: 'error',
      });
      continue;
    }
    const band = card.band;
    if (!band) {
      findings.push({
        file: snapshot.relativePath,
        line: lineOf(snapshot, 'band'),
        rule: 'KF004',
        message: `band 格式非法：\`${JSON.stringify(rawBand)}\`，应为两个数字组成的 [min, max]`,
        severity: 'error',
      });
      continue;
    }
    if (band[0] > band[1]) {
      findings.push({
        file: snapshot.relativePath,
        line: lineOf(snapshot, 'band'),
        rule: 'KF004',
        message: `band 区间非法：min (${band[0]}) > max (${band[1]})`,
        severity: 'error',
      });
    }
  }

  const withBand = ageCards.filter((snapshot) => snapshot.card?.band);
  for (let i = 0; i < withBand.length; i += 1) {
    for (let j = i + 1; j < withBand.length; j += 1) {
      const a = withBand[i];
      const b = withBand[j];
      if (!a?.card?.band || !b?.card?.band) continue;
      const [aMin, aMax] = a.card.band;
      const [bMin, bMax] = b.card.band;
      const overlapMin = Math.max(aMin, bMin);
      const overlapMax = Math.min(aMax, bMax);
      const later = a.filePath <= b.filePath ? b : a;
      const other = later === a ? b : a;
      if (overlapMin < overlapMax) {
        findings.push({
          file: later.relativePath,
          line: lineOf(later, 'band'),
          rule: 'KF004',
          message: `band 区间与 \`${other.card?.id}\` 重叠：[${overlapMin}, ${overlapMax}]（${other.card?.id} = [${other.card?.band?.[0]}, ${other.card?.band?.[1]}]）`,
          severity: 'error',
        });
      } else if (overlapMin === overlapMax && overlapMin >= aMin && overlapMin <= aMax && overlapMin >= bMin && overlapMin <= bMax) {
        notes.push({
          file: later.relativePath,
          line: lineOf(later, 'band'),
          rule: 'KF004',
          message: `band 边界相接：${a.card?.id} [${aMin}, ${aMax}] 与 ${b.card?.id} [${bMin}, ${bMax}] 共享端点 ${overlapMin}（非重叠，允许）`,
          severity: 'note',
        });
      }
    }
  }

  return { findings, notes };
}

/** Rule KF005 — `level` is one of the allowed values. */
function checkKF005(snapshot: FileSnapshot): LintFinding[] {
  const { card, relativePath } = snapshot;
  if (!card) return [];
  if ((LEVELS as readonly string[]).includes(card.level)) return [];
  return [
    {
      file: relativePath,
      line: lineOf(snapshot, 'level'),
      rule: 'KF005',
      message: `level \`${String(card.level)}\` 非法：必须是 ${LEVELS.join(' / ')} 之一`,
      severity: 'error',
    },
  ];
}

/**
 * Rule KF006 — every `theory-links` target exists in the library.
 * Dangling links registered in `lint.config.json` are reported as notes
 * (planned cards), all others are errors.
 */
function checkKF006(
  snapshots: FileSnapshot[],
  knownIds: Set<string>,
  knownGaps: KnownGap[],
): { findings: LintFinding[]; notes: LintFinding[] } {
  const findings: LintFinding[] = [];
  const notes: LintFinding[] = [];

  for (const snapshot of snapshots) {
    const card = snapshot.card;
    if (!card) continue;
    for (const target of card['theory-links'] ?? []) {
      if (knownIds.has(target)) continue;
      const gap = knownGaps.find(
        (entry) => entry.from === card.id && entry.target === target,
      );
      if (gap) {
        notes.push({
          file: snapshot.relativePath,
          line: lineOf(snapshot, 'theory-links'),
          rule: 'KF006',
          message: `已登记的知识缺口：\`${target}\` 尚未撰写（${gap.reason}）`,
          severity: 'note',
        });
        continue;
      }
      findings.push({
        file: snapshot.relativePath,
        line: lineOf(snapshot, 'theory-links'),
        rule: 'KF006',
        message: `theory-links 指向不存在的卡片 \`${target}\``,
        severity: 'error',
      });
    }
  }
  return { findings, notes };
}

/** Rule KF007 — valid UTF-8, no CRLF line endings. */
function checkKF007(snapshot: FileSnapshot): LintFinding[] {
  const findings: LintFinding[] = [];
  if (!snapshot.isValidUtf8) {
    findings.push({
      file: snapshot.relativePath,
      line: 1,
      rule: 'KF007',
      message: '文件不是合法的 UTF-8 编码',
      severity: 'error',
    });
  }
  if (snapshot.hasCrlf) {
    findings.push({
      file: snapshot.relativePath,
      line: 1,
      rule: 'KF007',
      message: '文件包含 CRLF 换行符（应为 LF）',
      severity: 'error',
    });
  }
  return findings;
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

/** Load `lint.config.json`; a missing file yields an empty gap registry. */
export function loadLintConfig(configPath?: string): LintConfig {
  const path = configPath ?? resolve(REPO_ROOT, 'lint.config.json');
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as LintConfig).knownGaps)) {
      return parsed as LintConfig;
    }
  } catch {
    // No config file or invalid JSON: run without a gap registry.
  }
  return { knownGaps: [] };
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/** Options accepted by `lintDirectory`. */
export interface LintOptions {
  /** Path to `lint.config.json`. */
  configPath?: string;
  /** Base directory used to render relative paths in findings. */
  baseDir?: string;
}

/** Result of a lint run. */
export interface LintReport {
  /** Blocking violations (exit code 1 when non-empty). */
  errors: LintFinding[];
  /** Advisory notes (never affect the exit code). */
  notes: LintFinding[];
  /** Number of inspected files. */
  fileCount: number;
}

/**
 * Lint every card below `dir`.
 * The whole directory is read before the rules run, because KF002, KF004 and
 * KF006 are cross-file rules.
 */
export function lintDirectory(dir = 'knowledge', options: LintOptions = {}): LintReport {
  const root = resolveKnowledgeDir(dir);
  const snapshots = snapshotDirectory(root);
  const config = loadLintConfig(options.configPath);

  const errors: LintFinding[] = [];
  const notes: LintFinding[] = [];

  const idOccurrences = new Map<string, FileSnapshot[]>();
  for (const snapshot of snapshots) {
    const id = snapshot.card?.id;
    if (!id) continue;
    const list = idOccurrences.get(id) ?? [];
    list.push(snapshot);
    idOccurrences.set(id, list);
  }

  const knownIds = new Set(snapshots.map((s) => s.card?.id).filter((id): id is string => !!id));

  for (const snapshot of snapshots) {
    errors.push(...checkKF001(snapshot));
    errors.push(...checkKF002(snapshot, idOccurrences));
    errors.push(...checkKF003(snapshot));
    errors.push(...checkKF005(snapshot));
    errors.push(...checkKF007(snapshot));
  }

  const bandResult = checkKF004(snapshots);
  errors.push(...bandResult.findings);
  notes.push(...bandResult.notes);

  const linkResult = checkKF006(snapshots, knownIds, config.knownGaps);
  errors.push(...linkResult.findings);
  notes.push(...linkResult.notes);

  errors.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
  notes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  return { errors, notes, fileCount: snapshots.length };
}

/**
 * Apply the automatically fixable violations: CRLF -> LF (KF007).
 * Returns the list of fixed file paths. No knowledge content is touched.
 */
export function applyFixes(dir = 'knowledge'): string[] {
  const root = resolveKnowledgeDir(dir);
  const fixed: string[] = [];
  for (const filePath of listMarkdownFiles(root)) {
    const buffer = readFileSync(filePath);
    if (!buffer.includes(0x0d)) continue;
    writeFileSync(filePath, buffer.toString('utf-8').replace(/\r\n/g, '\n'), 'utf-8');
    fixed.push(toRepoRelative(filePath));
  }
  return fixed;
}

/** Format one finding as `file:line: RULE_ID message`. */
export function formatFinding(finding: LintFinding): string {
  return `${finding.file}:${finding.line}: ${finding.rule} ${finding.message}`;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

interface CliOptions {
  dir: string;
  fix: boolean;
  json: boolean;
  configPath?: string;
}

/** Parse command line arguments. */
export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { dir: 'knowledge', fix: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--fix') {
      options.fix = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--config') {
      options.configPath = argv[i + 1];
      i += 1;
    } else if (arg?.startsWith('--config=')) {
      options.configPath = arg.slice('--config='.length);
    } else if (arg === '--help' || arg === '-h') {
      options.dir = '--help';
    } else if (arg && !arg.startsWith('-')) {
      options.dir = arg;
    }
  }
  return options;
}

/** Run the linter as a CLI. Returns the process exit code. */
export function runCli(argv: string[] = process.argv.slice(2)): number {
  const options = parseArgs(argv);

  if (options.dir === '--help') {
    process.stdout.write(
      [
        'Usage: npm run lint -- [dir] [--fix] [--json] [--config <path>]',
        '',
        '  dir      directory holding the knowledge cards (default: knowledge)',
        '  --fix    automatically fix CRLF line endings (KF007); never edits content',
        '  --json   print the report as JSON',
        '  --config path to lint.config.json (known-gap registry)',
        '',
      ].join('\n'),
    );
    return 0;
  }

  let fixedFiles: string[] = [];
  if (options.fix) {
    fixedFiles = applyFixes(options.dir);
  }

  const report = lintDirectory(options.dir, { configPath: options.configPath });

  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ...report, fixedFiles }, null, 2)}\n`);
    return report.errors.length > 0 ? 1 : 0;
  }

  for (const finding of report.errors) {
    process.stderr.write(`${formatFinding(finding)}\n`);
  }
  for (const finding of report.notes) {
    process.stdout.write(`NOTE ${formatFinding(finding)}\n`);
  }
  for (const file of fixedFiles) {
    process.stdout.write(`FIXED ${file}: CRLF -> LF\n`);
  }

  const summary =
    `lint: ${report.fileCount} 个文件，${report.errors.length} 个违例，${report.notes.length} 条备注` +
    (fixedFiles.length > 0 ? `，自动修复 ${fixedFiles.length} 个文件` : '');
  process.stdout.write(`${summary}\n`);

  return report.errors.length > 0 ? 1 : 0;
}

const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(entry).href === import.meta.url || entry.endsWith('lint-knowledge.ts');
})();

if (invokedDirectly) {
  process.exitCode = runCli();
}
