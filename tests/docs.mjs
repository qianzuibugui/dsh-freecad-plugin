/**
 * 文档一致性测试（无需 FreeCAD / 无需宿主）：README / SKILL / locale / package / 矩阵与工具面同步。
 *
 * 为什么要有：v0.10 的「暂时移除 TechDraw」只改了 index.js，README/SKILL/locale/矩阵仍写 33 工具，
 * 但 unit + e2e 全绿——没有任何测试比对「文档说的」和「代码注册的」。本测试补上这个缺口。
 *
 * 跑法：node tests/docs.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createToolSpecs, VERSION } from '../lib/tool-specs.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const names = createToolSpecs({ get: () => undefined }, {}).map((s) => s.spec.name);
const REMOVED = ['fc_techdraw_export', 'fc_techdraw_dimension', 'fc_export_dxf'];
const REMOVED_RE = /fc_techdraw_export|fc_techdraw_dimension|fc_export_dxf/;
const TECH_RE = /techdraw|dxf/i;

let passed = 0;
const failures = [];
const t = (name, fn) => {
    try {
        fn();
        passed++;
        console.error('✓ ' + name);
    }
    catch (e) {
        failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
        console.error('✗ ' + name);
    }
};

t('docs: package.json 版本 / 描述 / files 与工具面一致', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.version, VERSION);
    assert.ok(String(pkg.description).includes(names.length + ' 个工具'), 'description 应写 ' + names.length + ' 个工具');
    for (const n of REMOVED)
        assert.equal(String(pkg.description).includes(n), false, 'description 仍提到 ' + n);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('README.en.md'), 'files 缺 README.en.md');
    assert.ok(pkg.files.includes('tests/BEHAVIOR_MATRIX.md'), 'files 缺 tests/BEHAVIOR_MATRIX.md');
    assert.ok(pkg.scripts && pkg.scripts.test && pkg.scripts['test:e2e'], '缺少 test scripts');
});

t('docs: README.md 工具数 / 清单同步，且不再宣传已移除工具', () => {
    const s = read('README.md');
    assert.ok(s.includes(names.length + ' 个'), 'README 应写 ' + names.length + ' 个');
    assert.ok(s.includes(names.length + ' 个 = 13 读 + 20 写'), 'README 工具一览计数应为 33 = 13 读 + 20 写');
    assert.equal(REMOVED_RE.test(s), false, 'README 仍提到已移除工具');
    assert.equal(TECH_RE.test(s), false, 'README 仍提到 techdraw / dxf');
    assert.ok(s.includes('docs/LIMITATIONS.md'), 'README 应链接 LIMITATIONS');
});

t('docs: README.en.md 同步', () => {
    const s = read('README.en.md');
    assert.ok(s.includes(names.length + ' tools'), 'README.en 应写 30 tools');
    assert.ok(s.includes(names.length + ' = 13 read + 20 write'), 'README.en 工具一览计数应为 33 = 13 read + 20 write');
    assert.equal(REMOVED_RE.test(s), false, 'README.en 仍提到已移除工具');
    assert.equal(TECH_RE.test(s), false, 'README.en 仍提到 techdraw / dxf');
});

t('docs: SKILL.md 同步，references 8 份且无 techdraw.md', () => {
    const s = read('skills/freecad-modeling/SKILL.md');
    assert.ok(s.includes(names.length + ' 个'), 'SKILL 应写 ' + names.length + ' 个');
    assert.equal(REMOVED_RE.test(s), false, 'SKILL 仍提到已移除工具');
    assert.equal(TECH_RE.test(s), false, 'SKILL 仍提到 techdraw / dxf');
    const refs = readdirSync(path.join(root, 'skills/freecad-modeling/references')).filter((f) => f.endsWith('.md'));
    assert.equal(refs.length, 8, 'references 应为 8 份: ' + refs.join(','));
    assert.ok(refs.includes('assembly.md'), 'references 缺 assembly.md');
    assert.ok(s.includes('fc_assembly'), 'SKILL 应提到 fc_assembly');
    assert.equal(existsSync(path.join(root, 'skills/freecad-modeling/references/techdraw.md')), false, 'techdraw.md 仍存在');
});

t('docs: locale zh/en 同步', () => {
    const zh = JSON.parse(read('locale/zh.json'));
    const en = JSON.parse(read('locale/en.json'));
    assert.ok(zh.meta.description.includes(names.length + ' 个工具'), 'zh 描述应写 30 个工具');
    assert.ok(en.meta.description.includes('Thirty-three tools'), 'en 描述应以 Thirty-three tools 开头');
    for (const [label, s] of [['zh', zh.meta.description], ['en', en.meta.description]]) {
        assert.equal(REMOVED_RE.test(s), false, label + ' 仍提到已移除工具');
        assert.equal(TECH_RE.test(s), false, label + ' 仍提到 techdraw / dxf');
    }
});

t('docs: DETAIL.md / LIMITATIONS.md 不再含已移除工具', () => {
    const detail = read('docs/DETAIL.md');
    assert.ok(detail.includes(names.length + ' 个'), 'DETAIL 应写 ' + names.length + ' 个');
    assert.equal(REMOVED_RE.test(detail), false, 'DETAIL 仍提到已移除工具');
    const lim = read('docs/LIMITATIONS.md');
    assert.equal(REMOVED_RE.test(lim), false, 'LIMITATIONS 仍提到已移除工具');
    assert.equal(lim.includes('## TechDraw 工程图'), false, 'LIMITATIONS 仍有 TechDraw 章节');
});

t('docs: BEHAVIOR_MATRIX 工具行与工具面完全一致', () => {
    const rows = read('tests/BEHAVIOR_MATRIX.md').split(/\r?\n/)
        .map((l) => /^\|\s*`(fc_[a-z_]+)`\s*\|/.exec(l))
        .filter(Boolean)
        .map((m) => m[1]);
    assert.equal(rows.length, names.length, '矩阵工具行数=' + rows.length);
    assert.deepEqual([...rows].sort(), [...names].sort());
    assert.equal(REMOVED_RE.test(read('tests/BEHAVIOR_MATRIX.md')), false, '矩阵仍提到已移除工具');
});

t('docs: ROADMAP / PLAN 反映 2.2.0 与 33 工具', () => {
    for (const f of ['docs/ROADMAP.md', 'docs/PLAN.md']) {
        const s = read(f);
        assert.ok(s.includes('2.2.0'), f + ' 应提到 2.2.0');
        assert.ok(s.includes('33'), f + ' 应提到 33 工具');
    }
    assert.ok(read('docs/ROADMAP.md').includes('v2.2.0'), 'ROADMAP 当前状态应为 v2.2.0');
});

t('docs: CHANGELOG 有 2.1.0 / 2.0.0 条目', () => {
    const s = read('CHANGELOG.md');
    assert.ok(s.includes('## [2.1.0]'), 'CHANGELOG 缺 [2.1.0]');
    assert.ok(s.includes('## [2.0.0]'), 'CHANGELOG 缺 [2.0.0]');
    assert.ok(s.includes('TechDraw'), 'CHANGELOG 2.0.0 应说明移除 TechDraw');
});

t('docs: CHANGELOG / ROADMAP 有 2.1.1（daemon 看护误杀修复）', () => {
    assert.ok(read('CHANGELOG.md').includes('## [2.1.1]'), 'CHANGELOG 缺 [2.1.1]');
    assert.ok(read('CHANGELOG.md').includes('pending.size'), 'CHANGELOG 2.1.1 应说明 busy 跳过探活');
    assert.ok(read('docs/ROADMAP.md').includes('v2.1.1'), 'ROADMAP 当前状态应为 v2.1.1');
});
t('docs: CHANGELOG 有 2.2.0 / fc_assembly 条目', () => {
    const s = read('CHANGELOG.md');
    assert.ok(s.includes('## [2.2.0]'), 'CHANGELOG 缺 [2.2.0]');
    assert.ok(s.includes('fc_assembly'), 'CHANGELOG 2.2.0 应说明 fc_assembly');
    assert.ok(read('docs/LIMITATIONS.md').includes('fc_assembly'), 'LIMITATIONS 应说明 fc_assembly 边界');
    assert.ok(read('docs/DETAIL.md').includes('fc_assembly'), 'DETAIL 应提到 fc_assembly');
    assert.ok(read('docs/INTEGRATION.md').includes('33 个'), 'INTEGRATION 应写 33 个工具');
});

t('docs: index.js 已拆分为薄入口，工具面在 lib/tool-specs.js', () => {
    const s = read('index.js');
    assert.ok(s.includes('createToolSpecs'), 'index.js 应使用 createToolSpecs');
    assert.ok(s.includes('defineTool'), 'index.js 应保留 defineTool');
    assert.ok(s.includes('registerBundledSkill'), 'index.js 应保留 skill 注册');
    assert.ok(s.includes('daemon-watchdog'), 'index.js 应保留 daemon 看护');
    assert.equal(REMOVED_RE.test(s), false, 'index.js 仍提到已移除工具');
    assert.ok(existsSync(path.join(root, 'lib/tool-specs.js')), 'lib/tool-specs.js 不存在');
});

t('docs: README 的 unit 断言数与实际一致', () => {
    const r = spawnSync(process.execPath, [path.join(here, 'unit.mjs')], { encoding: 'utf8' });
    assert.equal(r.status, 0, 'unit.mjs 失败: ' + String(r.stderr || r.stdout).slice(-300));
    const m = /UNIT: (\d+) passed/.exec(String(r.stdout));
    assert.ok(m, 'unit 输出里没有 UNIT: N passed');
    assert.ok(read('README.md').includes(m[1] + ' 条断言'), 'README.md 应写 ' + m[1] + ' 条断言');
    assert.ok(read('README.en.md').includes(m[1] + ' assertions'), 'README.en.md 应写 ' + m[1] + ' assertions');
});

console.log('');
console.log('DOCS: ' + String(passed) + ' passed, ' + String(failures.length) + ' failed');
if (failures.length) {
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('DOCS_DONE');
process.exit(0);
