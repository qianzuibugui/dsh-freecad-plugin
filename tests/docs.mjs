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
import { TOOL_MANIFEST, READ_TOOLS, WRITE_TOOLS } from '../lib/manifest.js';
import { checkDocs } from '../lib/docs-gen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');
const names = createToolSpecs({ get: () => undefined }, {}).map((s) => s.spec.name);
// v2.10.0 恢复 TechDraw 页面导出 + 尺寸标注；DXF 仍不在工具面。
const REMOVED = ['fc_export_dxf'];
const REMOVED_RE = /fc_export_dxf/;
const DXF_RE = /dxf/i;
const pkg = JSON.parse(read('package.json'));
const market = JSON.parse(read('docs/market-entry.json'));
// 读写分类：fc_headless（v2.9.0）、fc_techdraw_*（v2.10.0）、fc_deliver（v2.12.0）是写工具；v2.13.0 新增只读 fc_deliver_verify → 14 读；v2.15.0 新增写工具 fc_cam → 14 读 + 26 写 = 40。
const READ_N = 14;
const WRITE_N = names.length - READ_N;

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
    assert.ok(s.includes(names.length + ' 个 = ' + READ_N + ' 读 + ' + WRITE_N + ' 写'), 'README 工具一览计数应为 ' + names.length + ' = ' + READ_N + ' 读 + ' + WRITE_N + ' 写');
    assert.equal(REMOVED_RE.test(s), false, 'README 仍提到已移除工具');
    assert.equal(DXF_RE.test(s), false, 'README 仍提到已移除的 DXF');
    assert.ok(s.includes('docs/LIMITATIONS.md'), 'README 应链接 LIMITATIONS');
});

t('docs: README.en.md 同步', () => {
    const s = read('README.en.md');
    assert.ok(s.includes(names.length + ' tools'), 'README.en 应写 ' + names.length + ' tools');
    assert.ok(s.includes(names.length + ' = ' + READ_N + ' read + ' + WRITE_N + ' write'), 'README.en 工具一览计数应为 ' + names.length + ' = ' + READ_N + ' read + ' + WRITE_N + ' write');
    assert.equal(REMOVED_RE.test(s), false, 'README.en 仍提到已移除工具');
    assert.equal(DXF_RE.test(s), false, 'README.en 仍提到已移除的 DXF');
});

t('docs: SKILL.md 同步，references 12 份且含 techdraw.md / enclosure.md / deliver.md', () => {
    const s = read('skills/freecad-modeling/SKILL.md');
    assert.ok(s.includes(names.length + ' 个'), 'SKILL 应写 ' + names.length + ' 个');
    assert.equal(REMOVED_RE.test(s), false, 'SKILL 仍提到已移除工具');
    assert.equal(DXF_RE.test(s), false, 'SKILL 仍提到已移除的 DXF');
    const refs = readdirSync(path.join(root, 'skills/freecad-modeling/references')).filter((f) => f.endsWith('.md'));
    assert.equal(refs.length, 12, 'references 应为 12 份: ' + refs.join(','));
    assert.ok(refs.includes('assembly.md'), 'references 缺 assembly.md');
    assert.ok(refs.includes('headless.md'), 'references 缺 headless.md');
    assert.ok(refs.includes('techdraw.md'), 'references 缺 techdraw.md');
    assert.ok(refs.includes('enclosure.md'), 'references 缺 enclosure.md');
    assert.ok(refs.includes('deliver.md'), 'references 缺 deliver.md');
    assert.ok(s.includes('fc_assembly'), 'SKILL 应提到 fc_assembly');
    assert.ok(s.includes('fc_headless'), 'SKILL 应提到 fc_headless');
    assert.ok(s.includes('fc_techdraw_export'), 'SKILL 应提到 fc_techdraw_export');
    assert.ok(s.includes('fc_techdraw_dimension'), 'SKILL 应提到 fc_techdraw_dimension');
    assert.ok(existsSync(path.join(root, 'skills/freecad-modeling/references/techdraw.md')), 'techdraw.md 不存在');
    assert.ok(existsSync(path.join(root, 'skills/freecad-modeling/references/deliver.md')), 'deliver.md 不存在');
});

t('docs: locale zh/en 同步', () => {
    const zh = JSON.parse(read('locale/zh.json'));
    const en = JSON.parse(read('locale/en.json'));
    assert.ok(zh.meta.description.includes(names.length + ' 个工具'), 'zh 描述应写 ' + names.length + ' 个工具');
    assert.ok(en.meta.description.includes('Forty tools'), 'en 描述应以 Forty tools 开头');
    for (const [label, s] of [['zh', zh.meta.description], ['en', en.meta.description]]) {
        assert.equal(REMOVED_RE.test(s), false, label + ' 仍提到已移除工具');
        assert.equal(DXF_RE.test(s), false, label + ' 仍提到已移除的 DXF');
    }
});

t('docs: DETAIL.md / LIMITATIONS.md 不再含已移除的 DXF 工具，且说明 TechDraw 恢复', () => {
    const detail = read('docs/DETAIL.md');
    assert.ok(detail.includes(names.length + ' 个'), 'DETAIL 应写 ' + names.length + ' 个');
    assert.equal(REMOVED_RE.test(detail), false, 'DETAIL 仍提到已移除工具');
    assert.ok(detail.includes('fc_techdraw_export') && detail.includes('fc_techdraw_dimension'), 'DETAIL 应说明恢复的 TechDraw 工具');
    const lim = read('docs/LIMITATIONS.md');
    assert.equal(REMOVED_RE.test(lim), false, 'LIMITATIONS 仍提到已移除工具');
    assert.ok(lim.includes('## TechDraw 工程图'), 'LIMITATIONS 应有 TechDraw 工程图章节');
});
t('docs: LIMITATIONS 不再写「2D 工程图已移除」的旧句（v2.10.0 已恢复 TechDraw）', () => {
    const lim = read('docs/LIMITATIONS.md');
    assert.equal(/2D 工程图[^\n]*已移除/.test(lim), false, 'LIMITATIONS 仍写 2D 工程图已移除');
    assert.equal(/工程图\s*\/\s*DXF\s*已移除/.test(lim), false, 'LIMITATIONS 仍写工程图 / DXF 已移除');
    assert.ok(lim.includes('fc_techdraw_export'), 'LIMITATIONS 应说明恢复的 fc_techdraw_export');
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

t('docs: 当前状态版本 = VERSION（README / SKILL / DETAIL / ROADMAP / MATRIX / PLAN）', () => {
    assert.ok(read('README.md').includes('当前版本：v' + VERSION), 'README 当前版本行');
    assert.ok(read('README.en.md').includes('Current version: v' + VERSION), 'README.en 当前版本行');
    assert.ok(read('skills/freecad-modeling/SKILL.md').includes('当前版本：v' + VERSION), 'SKILL 当前版本行');
    assert.ok(read('docs/DETAIL.md').startsWith('# dsh-freecad-plugin 详情（v' + VERSION + '）'), 'DETAIL 标题版本');
    assert.ok(read('docs/ROADMAP.md').includes('**当前状态**：**v' + VERSION + '**'), 'ROADMAP 当前状态');
    assert.ok(read('docs/ROADMAP.md').includes('## 二、已完成（v0.1.0 → v' + VERSION + '）'), 'ROADMAP 已完成标题');
    assert.ok(read('tests/BEHAVIOR_MATRIX.md').includes('当前版本：v' + VERSION), 'MATRIX 当前版本行');
    assert.ok(read('docs/PLAN.md').includes('v' + VERSION + ' 更新'), 'PLAN 更新注记');
    const planLast = read('docs/PLAN.md').split(/\r?\n/).filter((l) => l.trim()).pop() || '';
    assert.ok(planLast.startsWith('*最后更新：') && planLast.includes('· v' + VERSION), 'PLAN 末尾最后更新版本');
});
t('docs: market-entry.json 版本 / 描述 / 工具数与当前状态一致', () => {
    assert.equal(market.versions[0].version, VERSION);
    assert.equal(market.name, pkg.name);
    assert.equal(String(market.repository.url).replace(/\.git$/, ''), String(pkg.repository.url).replace(/\.git$/, ''));
    assert.ok(String(market.description.en).includes(names.length + ' tools'), 'market en 描述应写 ' + names.length + ' tools');
    assert.ok(String(market.description.zh).includes(names.length + ' 个工具'), 'market zh 描述应写 ' + names.length + ' 个工具');
    for (const n of ['fc_assembly', 'fc_enclosure']) {
        assert.ok(String(market.description.en).includes(n), 'market en 描述缺 ' + n);
        assert.ok(String(market.description.zh).includes(n), 'market zh 描述缺 ' + n);
    }
});
t('docs: 当前状态不再写旧计数（断言数）', () => {
    // 只列真正过时的数字；docs 断言数现在是 17，由「文档里的测试计数与实际一致」那条锁住。
    const stale = ['116 断言', '132 条断言', '132 断言', '13 断言', '13 assertions'];
    for (const f of ['README.md', 'README.en.md', 'docs/DETAIL.md', 'docs/ROADMAP.md', 'tests/BEHAVIOR_MATRIX.md']) {
        const s = read(f);
        for (const x of stale)
            assert.equal(s.includes(x), false, f + ' 仍写 ' + x);
    }
});
t('docs: 当前状态行的工具数 = manifest（README / ROADMAP / MATRIX）', () => {
    assert.ok(read('README.md').includes('**当前版本：v' + VERSION + '**（' + names.length + ' 个工具 · ' + READ_N + ' 读 + ' + WRITE_N + ' 写）'), 'README 当前版本行');
    assert.ok(read('README.en.md').includes('**Current version: v' + VERSION + '** (' + names.length + ' tools · ' + READ_N + ' read + ' + WRITE_N + ' write)'), 'README.en 当前版本行');
    assert.ok(read('docs/ROADMAP.md').includes('**v' + VERSION + '** · ' + names.length + ' 个工具'), 'ROADMAP 当前状态工具数');
    assert.ok(read('tests/BEHAVIOR_MATRIX.md').includes('当前版本：v' + VERSION + ' · ' + names.length + ' 个工具'), 'MATRIX 当前版本工具数');
});

t('docs: CHANGELOG 有 2.1.0 / 2.0.0 条目', () => {
    const s = read('CHANGELOG.md');
    assert.ok(s.includes('## [2.1.0]'), 'CHANGELOG 缺 [2.1.0]');
    assert.ok(s.includes('## [2.0.0]'), 'CHANGELOG 缺 [2.0.0]');
    assert.ok(s.includes('TechDraw'), 'CHANGELOG 2.0.0 应说明移除 TechDraw');
});

t('docs: CHANGELOG 有 2.1.1（daemon 看护误杀修复）', () => {
    assert.ok(read('CHANGELOG.md').includes('## [2.1.1]'), 'CHANGELOG 缺 [2.1.1]');
    assert.ok(read('CHANGELOG.md').includes('pending.size'), 'CHANGELOG 2.1.1 应说明 busy 跳过探活');
});
t('docs: CHANGELOG 有 2.2.0 / fc_assembly 条目', () => {
    const s = read('CHANGELOG.md');
    assert.ok(s.includes('## [2.2.0]'), 'CHANGELOG 缺 [2.2.0]');
    assert.ok(s.includes('fc_assembly'), 'CHANGELOG 2.2.0 应说明 fc_assembly');
    assert.ok(read('docs/LIMITATIONS.md').includes('fc_assembly'), 'LIMITATIONS 应说明 fc_assembly 边界');
    assert.ok(read('docs/DETAIL.md').includes('fc_assembly'), 'DETAIL 应提到 fc_assembly');
    assert.ok(read('docs/INTEGRATION.md').includes(names.length + ' 个'), 'INTEGRATION 应写 ' + names.length + ' 个工具');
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
t('docs: manifest 与 createToolSpecs 工具面一致（名字集合 / 读+写计数 / key）', () => {
    assert.equal(TOOL_MANIFEST.length, names.length, 'manifest 工具数=' + TOOL_MANIFEST.length);
    assert.deepEqual(TOOL_MANIFEST.map((m) => m.name).sort(), [...names].sort(), 'manifest 名字集合与工具面不一致');
    assert.equal(new Set(TOOL_MANIFEST.map((m) => m.key)).size, TOOL_MANIFEST.length, 'manifest key 重复');
    assert.equal(READ_TOOLS.length, READ_N, 'manifest 读工具数=' + READ_TOOLS.length);
    assert.equal(WRITE_TOOLS.length, WRITE_N, 'manifest 写工具数=' + WRITE_TOOLS.length);
    for (const m of TOOL_MANIFEST) {
        assert.ok(m.summary && m.summaryEn && m.method && m.family, m.name + ' manifest 字段不完整');
        assert.ok(m.mode === 'read' || m.mode === 'write', m.name + ' mode');
    }
});
t('docs: 工具表 == manifest 重新生成结果（npm run docs:gen 无漂移）', () => {
    const drift = checkDocs(root);
    assert.deepEqual(drift, [], '以下文档与 lib/manifest.js 生成结果不一致（运行 npm run docs:gen）: ' + drift.join(', '));
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.scripts['docs:gen'], 'node scripts/docs-gen.mjs');
    assert.equal(pkg.scripts['docs:check'], 'node scripts/docs-gen.mjs --check');
    assert.ok(existsSync(path.join(root, 'scripts/docs-gen.mjs')), 'scripts/docs-gen.mjs 不存在');
});

t('docs: 文档里的测试计数与实际一致（unit / host 实测）', () => {
    const r = spawnSync(process.execPath, [path.join(here, 'unit.mjs')], { encoding: 'utf8' });
    assert.equal(r.status, 0, 'unit.mjs 失败: ' + String(r.stderr || r.stdout).slice(-300));
    const m = /UNIT: (\d+) passed/.exec(String(r.stdout));
    assert.ok(m, 'unit 输出里没有 UNIT: N passed');
    const h = spawnSync(process.execPath, [path.join(here, 'host.mjs')], { encoding: 'utf8' });
    assert.equal(h.status, 0, 'host.mjs 失败: ' + String(h.stderr || h.stdout).slice(-300));
    const hm = /HOST: (\d+) passed/.exec(String(h.stdout));
    assert.ok(hm, 'host 输出里没有 HOST: N passed');
    const unitN = m[1], hostN = hm[1];
    assert.ok(read('README.md').includes(unitN + ' 条断言'), 'README.md 应写 ' + unitN + ' 条断言');
    assert.ok(read('README.en.md').includes(unitN + ' assertions'), 'README.en.md 应写 ' + unitN + ' assertions');
    assert.ok(read('docs/DETAIL.md').includes(unitN + ' 断言'), 'DETAIL.md 应写 ' + unitN + ' 断言');
    assert.ok(read('docs/ROADMAP.md').includes(unitN + ' 断言'), 'ROADMAP.md 应写 ' + unitN + ' 断言');
    assert.ok(read('tests/BEHAVIOR_MATRIX.md').includes('（' + unitN + ' 断言）'), 'MATRIX 应写 （' + unitN + ' 断言）');
    assert.ok(read('docs/DETAIL.md').includes(hostN + ' 断言'), 'DETAIL.md 应写 host ' + hostN + ' 断言');
    assert.ok(read('docs/ROADMAP.md').includes(hostN + ' 断言'), 'ROADMAP.md 应写 host ' + hostN + ' 断言');
    assert.ok(read('README.md').includes(hostN + ' + '), 'README.md 工具面/文档行应写 host ' + hostN);
    assert.ok(read('README.en.md').includes(hostN + ' + '), 'README.en.md 工具面/文档行应写 host ' + hostN);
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
