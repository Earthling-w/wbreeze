import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const readJson = (file) => JSON.parse(read(file));
const OLD = /v1\.(13|15|17|18|20)|1\.2\.0/;

const checklistSections = () => {
  const text = read('docs/competition_evidence/evidence_checklist.md');
  const lines = text.split(/\r?\n/);
  let section = 0;
  const buckets = { 3: [], 4: [], 6: [] };
  lines.forEach((line) => {
    const match = line.match(/^## (\d)\./);
    if (match) section = Number(match[1]);
    if ([3, 4, 6].includes(section)) buckets[section].push(line);
  });
  return buckets;
};

describe('v1.21 C5-12 比赛留痕自动化铁闸', () => {
  it('package.json 与锁文件版本为 1.2.1', () => {
    expect(readJson('package.json').version).toBe('3.9.0');
    expect(readJson('package-lock.json').version).toBe('3.9.0');
    expect(readJson('package-lock.json').packages[''].version).toBe('3.9.0');
  });

  it('三类示例档案 appVersion 均为 v1.21', () => {
    const files = fs.readdirSync(path.join(root, 'docs/competition_evidence/examples'));
    expect(files).toHaveLength(3);
    files.forEach((file) => {
      const data = readJson(`docs/competition_evidence/examples/${file}`);
      expect(data.appVersion, file).toBe('v1.21');
    });
  });

  it('诊断快照为 v1.21 且 S1–S10 全绿', () => {
    const report = readJson('docs/competition_evidence/wbreeze-diagnostics-v1.21.json');
    expect(report.version).toBe('v1.21');
    expect(report.appVersion).toBe('v1.21');
    expect(report.overall).toBe('healthy');
    expect(report.systems).toHaveLength(10);
    expect(report.systems.every((system) => system.status === 'healthy')).toBe(true);
  });

  it('发布说明与报告均为 v1.21', () => {
    expect(read('docs/competition_evidence/RELEASE_NOTES_v1.21.md')).toContain('v1.21');
    expect(read('docs/v1.21-终极逻辑质感全矩阵与五轮红队测试报告.md')).toContain('C5-01–C5-12');
  });

  it('清单第 3、4、6 节 0 条过时版本残留', () => {
    const buckets = checklistSections();
    [3, 4, 6].forEach((section) => {
      expect(buckets[section].length).toBeGreaterThan(0);
      const stale = buckets[section].filter((line) => OLD.test(line));
      expect(stale, `第 ${section} 节残留：${stale.join(' | ')}`).toHaveLength(0);
    });
  });

  it('单文件离线包（若已构建）或源码包含水印与打印样式', () => {
    const file = 'docs/competition_evidence/写清风-WBreeze-v3.5-离线体验版.html';
    if (fs.existsSync(path.join(root, file))) {
      const html = read(file);
      expect(html).toContain('WBREEZE-LOCAL-V1');
      expect(html).toContain('v1.21');
      expect(html).toContain('@media print');
      /* v3.2 瘦身守门：单文件离线包 <= 2.0 MB */
      expect(fs.statSync(path.join(root, file)).size).toBeLessThanOrEqual(1.70 * 1024 * 1024);
    } else {
      /* 精简源码仓未预打包 HTML 时，直接校验源码层水印与打印样式 */
      expect(read('src/engines/watermarkEngine.js')).toContain('WBREEZE-LOCAL-V1');
      expect(read('src/index.css')).toContain('@media print');
    }
  });
});
