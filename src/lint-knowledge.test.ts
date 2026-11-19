/**
 * Unit tests for the knowledge layer linter.
 *
 * Two parts:
 *  1. fixture directory with deliberate violations — every rule KF001-KF007
 *     must be detected;
 *  2. the real `knowledge/` directory — must be clean (zero violations).
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  applyFixes,
  formatFinding,
  lintDirectory,
  loadLintConfig,
  parseArgs,
  runCli,
} from './lint-knowledge.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const KNOWLEDGE_DIR = resolve(REPO_ROOT, 'knowledge');
const TSX_BIN = resolve(REPO_ROOT, 'node_modules/.bin/tsx');
const LINT_ENTRY = resolve(REPO_ROOT, 'src/lint-knowledge.ts');

/** A card that satisfies every rule. */
function validCard(overrides: Record<string, string> = {}, extraLines: string[] = []): string {
  const fields: Record<string, string> = {
    id: 'et-sample',
    title: '示例理论 (Sample)',
    category: '01-meta',
    level: 'meta-theory',
    originator: 'Someone',
    'core-concepts': '[概念一, 概念二]',
    'applicable-when': '[适用场景]',
    'conversation-moves': '[对话动作]',
    'risk-flags': '[不要用于无问题认知的案主]',
    sources: '[https://example.com]',
    ...overrides,
  };
  const body = [
    ...Object.entries(fields).map(([key, value]) => `${key}: ${value}`),
    ...extraLines,
  ].join('\n');
  return `---\n${body}\n---\n\n正文内容。\n`;
}

let fixtureDir: string;
let emptyConfigPath: string;
let fixtureReport: ReturnType<typeof lintDirectory>;

beforeAll(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), 'knowledge-lint-'));
  emptyConfigPath = join(fixtureDir, 'lint.config.json');
  writeFileSync(emptyConfigPath, JSON.stringify({ knownGaps: [] }, null, 2), 'utf-8');

  const write = (relativePath: string, content: string): void => {
    const target = join(fixtureDir, relativePath);
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, content, 'utf-8');
  };

  // KF002 — duplicate id (the later file by path order carries the finding)
  write('01-meta/et-first.md', validCard({ title: '先出现的卡 (First)' }));
  write('01-meta/et-second.md', validCard({ title: '重复 ID 的卡 (Second)' }));

  // a card that must pass every rule
  write('01-meta/et-clean.md', validCard({ id: 'et-clean', title: '完全合规的卡 (Clean)' }));

  // KF002 — wrong category prefix
  write(
    '02-human-behavior/hb-wrongprefix.md',
    validCard({ id: 'et-wrongprefix', title: '前缀错误', category: '02-human-behavior' }),
  );

  // KF003 — invalid category
  write(
    '01-meta/et-badcategory.md',
    validCard({ id: 'et-badcategory', title: '类别错误', category: '01-unknown-category' }),
  );

  // KF005 — invalid level
  write(
    '01-meta/et-badlevel.md',
    validCard({ id: 'et-badlevel', title: '层级错误', level: 'not-a-level' }),
  );

  // KF001 — missing required field
  write(
    '01-meta/et-missingtitle.md',
    '---\nid: et-missingtitle\ncategory: 01-meta\nlevel: meta-theory\n---\n\n正文。\n',
  );

  // KF001 — unparsable frontmatter
  write('01-meta/et-broken.md', '---\nid: et-broken\n  bad indent: [\n---\n\n正文。\n');

  // KF004 — overlapping bands
  write(
    '07-age-communication/age-sample-a.md',
    validCard({
      id: 'age-sample-a',
      title: '年龄段 A',
      category: '07-age-communication',
      level: 'communication-pattern',
    }, ['band: [6, 20]']),
  );
  write(
    '07-age-communication/age-sample-b.md',
    validCard({
      id: 'age-sample-b',
      title: '年龄段 B',
      category: '07-age-communication',
      level: 'communication-pattern',
    }, ['band: [13, 18]']),
  );

  // KF006 — dangling theory link
  write(
    '03-casework-models/cw-dangling.md',
    validCard({
      id: 'cw-dangling',
      title: '悬空链接',
      category: '03-casework-models',
      level: 'practice-model',
    }, ['theory-links: [et-nowhere]']),
  );

  // KF007 — CRLF line endings
  write('01-meta/et-crlf.md', validCard({ id: 'et-crlf', title: 'CRLF 文件' }).replace(/\n/g, '\r\n'));

  fixtureReport = lintDirectory(fixtureDir, { configPath: emptyConfigPath });
});

afterAll(() => {
  rmSync(fixtureDir, { recursive: true, force: true });
});

describe('lint rules on the fixture directory', () => {
  const rulesOf = (file: string): string[] =>
    fixtureReport.errors.filter((finding) => finding.file === file).map((finding) => finding.rule);

  it('detects a missing frontmatter field (KF001)', () => {
    expect(rulesOf('01-meta/et-missingtitle.md')).toContain('KF001');
  });

  it('detects an unparsable frontmatter (KF001)', () => {
    expect(rulesOf('01-meta/et-broken.md')).toContain('KF001');
  });

  it('detects a duplicated id (KF002)', () => {
    const duplicates = fixtureReport.errors.filter(
      (finding) => finding.rule === 'KF002' && finding.message.includes('id `et-sample` 重复'),
    );
    expect(duplicates).toHaveLength(1);
    // The finding is placed on the later occurrence and points at the first one.
    expect(duplicates[0]?.file).toBe('01-meta/et-second.md');
    expect(duplicates[0]?.message).toContain('01-meta/et-first.md');
  });

  it('detects a wrong category prefix (KF002)', () => {
    expect(rulesOf('02-human-behavior/hb-wrongprefix.md')).toContain('KF002');
  });

  it('detects an invalid category (KF003)', () => {
    expect(rulesOf('01-meta/et-badcategory.md')).toContain('KF003');
  });

  it('detects overlapping bands (KF004)', () => {
    const bandFindings = fixtureReport.errors.filter((finding) => finding.rule === 'KF004');
    expect(bandFindings.length).toBeGreaterThan(0);
    expect(bandFindings.some((finding) => finding.message.includes('age-sample-a'))).toBe(true);
  });

  it('detects an invalid level (KF005)', () => {
    expect(rulesOf('01-meta/et-badlevel.md')).toContain('KF005');
  });

  it('detects a dangling theory link (KF006)', () => {
    expect(rulesOf('03-casework-models/cw-dangling.md')).toContain('KF006');
  });

  it('detects CRLF line endings (KF007)', () => {
    expect(rulesOf('01-meta/et-crlf.md')).toContain('KF007');
  });

  it('covers every rule id', () => {
    const detected = new Set(fixtureReport.errors.map((finding) => finding.rule));
    for (const rule of ['KF001', 'KF002', 'KF003', 'KF004', 'KF005', 'KF006', 'KF007']) {
      expect(detected.has(rule)).toBe(true);
    }
  });

  it('reports the location as file:line: rule message', () => {
    const finding = fixtureReport.errors[0];
    expect(finding).toBeDefined();
    expect(formatFinding(finding!)).toMatch(/^.+:\d+: KF00\d .+/);
    expect(finding?.line).toBeGreaterThan(0);
  });

  it('does not flag a card that satisfies every rule', () => {
    expect(rulesOf('01-meta/et-clean.md')).toEqual([]);
    expect(rulesOf('01-meta/et-first.md')).toEqual([]);
  });
});

describe('lint on the real knowledge base', () => {
  const report = lintDirectory(KNOWLEDGE_DIR);

  it('reports zero violations', () => {
    expect(report.errors).toEqual([]);
    expect(report.fileCount).toBe(31);
  });

  it('reports the registered known gap as an advisory note only', () => {
    const note = report.notes.find((finding) => finding.rule === 'KF006');
    expect(note?.message).toContain('cw-reminiscence');
    expect(note?.severity).toBe('note');
  });

  it('reports band boundaries that only touch as notes, not errors', () => {
    const bandNotes = report.notes.filter((finding) => finding.rule === 'KF004');
    expect(bandNotes.length).toBeGreaterThan(0);
    expect(report.errors.filter((finding) => finding.rule === 'KF004')).toEqual([]);
  });
});

describe('known gap registry', () => {
  it('loads the repository registry', () => {
    const config = loadLintConfig();
    expect(config.knownGaps.some((gap) => gap.target === 'cw-reminiscence')).toBe(true);
  });

  it('downgrades a registered dangling link to a note', () => {
    const dir = mkdtempSync(join(tmpdir(), 'knowledge-gap-'));
    try {
      const configPath = join(dir, 'lint.config.json');
      writeFileSync(
        configPath,
        JSON.stringify({
          knownGaps: [{ from: 'cw-future', target: 'et-future', reason: '计划内' }],
        }),
        'utf-8',
      );
      mkdirSync(join(dir, '03-casework-models'), { recursive: true });
      writeFileSync(
        join(dir, '03-casework-models/cw-future.md'),
        validCard({
          id: 'cw-future',
          title: '前瞻卡',
          category: '03-casework-models',
          level: 'practice-model',
        }, ['theory-links: [et-future]']),
        'utf-8',
      );
      const report = lintDirectory(dir, { configPath });
      expect(report.errors).toEqual([]);
      expect(report.notes.some((note) => note.message.includes('et-future'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('automatic fixes', () => {
  it('converts CRLF to LF without touching the content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'knowledge-fix-'));
    try {
      const file = join(dir, 'et-crlf.md');
      writeFileSync(file, validCard({ id: 'et-crlf', title: 'CRLF' }).replace(/\n/g, '\r\n'), 'utf-8');
      const fixed = applyFixes(dir);
      expect(fixed).toHaveLength(1);
      const content = readFileSync(file, 'utf-8');
      expect(content.includes('\r\n')).toBe(false);
      expect(content).toContain('id: et-crlf');
      const report = lintDirectory(dir);
      expect(report.errors).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cli', () => {
  it('parses the arguments', () => {
    expect(parseArgs(['--fix', '--json', 'knowledge'])).toEqual({
      dir: 'knowledge',
      fix: true,
      json: true,
    });
  });

  it('exits with code 1 on violations', () => {
    let status = 0;
    try {
      execFileSync(TSX_BIN, [LINT_ENTRY, fixtureDir, '--config', emptyConfigPath], {
        stdio: 'pipe',
      });
    } catch (error) {
      status = (error as { status?: number }).status ?? 0;
    }
    expect(status).toBe(1);
  });

  it('exits with code 0 on the real knowledge base', () => {
    const output = execFileSync(TSX_BIN, [LINT_ENTRY], { encoding: 'utf-8', cwd: REPO_ROOT });
    expect(output).toContain('0 个违例');
  });

  it('prints violations to stderr in the documented format', () => {
    let stderr = '';
    try {
      execFileSync(TSX_BIN, [LINT_ENTRY, fixtureDir, '--config', emptyConfigPath], {
        stdio: 'pipe',
      });
    } catch (error) {
      stderr = String((error as { stderr?: Buffer }).stderr ?? '');
    }
    expect(stderr).toMatch(/KF00\d/);
    expect(stderr.split('\n').filter(Boolean).length).toBeGreaterThan(0);
  });

  it('returns the exit code through runCli', () => {
    // Silence the CLI output so the test report stays readable.
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(runCli([fixtureDir, '--config', emptyConfigPath])).toBe(1);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });
});
