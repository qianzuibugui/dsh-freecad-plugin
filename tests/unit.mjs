/**
 * 单元测试：纯函数层（无需 FreeCAD / 无需 RPC，Electron-as-node 直接跑）。
 * 覆盖 lib/scripts.js 的 5 个脚本生成器 + lib/skill.js 的 frontmatter 解析器。
 *
 * 跑法（本机无 node on PATH，用 DSH 的 Electron 当 node）：
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe' tests\unit.mjs
 *
 * 任何断言失败 exit 1。与 e2e.mjs 互补：e2e 验通道+脚本在真实 FreeCAD 的行为，
 * 这里验脚本生成的字符串正确性（pyLit / 格式分支 / 精度注入 / 标记行）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScript, exportScript, snapshotScript, restoreScript, femProbeScript } from '../lib/scripts.js';
import { parseSkillFrontmatter } from '../lib/skill.js';

const here = path.dirname(fileURLToPath(import.meta.url));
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

// ── scripts.js: auditScript ──
t('audit: FC_AUDIT_JSON 标记', () => assert.ok(auditScript().includes('FC_AUDIT_JSON')));
t('audit: 遍历文档与对象', () => {
    const s = auditScript();
    assert.ok(s.includes('FreeCAD.listDocuments()'));
    assert.ok(s.includes('doc.Objects'));
});
t('audit: 无实体时体积为 None', () => assert.ok(auditScript().includes('if e["solids"] else None')));

// ── scripts.js: exportScript ──
t('export: step 分支走 Part.export + .stp', () => {
    const s = exportScript({ fmt: 'step' });
    assert.ok(s.includes('Part.export(objs, out)'));
    assert.ok(s.includes('ext = "stp" if fmt == "step" else fmt'));
});
t('export: glb 分支走 ImportGui', () =>
    assert.ok(exportScript({ fmt: 'glb' }).includes('ImportGui.export(objs, out)')));
t('export: stl 分支用 ld/ad 网格化', () => {
    const s = exportScript({ fmt: 'stl' });
    assert.ok(s.includes('MeshPart.meshFromShape'));
    assert.ok(s.includes('LinearDeflection=ld'));
    assert.ok(s.includes('AngularDeflection=ad'));
});
t('export: 3mf 分支走 Mesh.export', () =>
    assert.ok(exportScript({ fmt: '3mf' }).includes('Mesh.export(objs, out)')));
t('export: 默认精度 0.1 / 0.5', () => {
    const s = exportScript({ fmt: 'stl' });
    assert.ok(s.includes('ld = 0.1'));
    assert.ok(s.includes('ad = 0.5'));
});
t('export: 自定义精度注入', () => {
    const s = exportScript({ fmt: 'stl', linearDeflection: 0.05, angularDeflection: 0.2 });
    assert.ok(s.includes('ld = 0.05'));
    assert.ok(s.includes('ad = 0.2'));
});
t('export: 非法精度落默认', () => {
    const s = exportScript({ fmt: 'stl', linearDeflection: 'garbage', angularDeflection: -1 });
    assert.ok(s.includes('ld = 0.1'));
    assert.ok(s.includes('ad = 0.5'));
});
t('export: null docName → None', () =>
    assert.ok(exportScript({ docName: null }).includes('docname = None')));
t('export: 字符串 docName 带引号', () =>
    assert.ok(exportScript({ docName: 'flange' }).includes('docname = "flange"')));
t('export: outPath 透传', () =>
    assert.ok(exportScript({ outPath: '/tmp/x.glb' }).includes('out = "/tmp/x.glb"')));
t('export: objNames 为 JSON 数组', () =>
    assert.ok(exportScript({ objNames: ['A', 'B'] }).includes('names = ["A","B"]')));
t('export: JSON + ERR 标记齐全', () => {
    const s = exportScript({});
    assert.ok(s.includes('FC_EXPORT_JSON'));
    assert.ok(s.includes('FC_EXPORT_ERR'));
});

// ── scripts.js: snapshotScript / restoreScript ──
t('snapshot: 标记 + saveCopy + docname None', () => {
    const s = snapshotScript({});
    assert.ok(s.includes('FC_SNAPSHOT_JSON'));
    assert.ok(s.includes('FC_SNAPSHOT_ERR'));
    assert.ok(s.includes('saveCopy'));
    assert.ok(s.includes('docname = None'));
});
t('restore: 标记 + open(snap) + snapPath 透传', () => {
    const s = restoreScript({ snapPath: '/tmp/s.FCStd' });
    assert.ok(s.includes('FC_RESTORE_JSON'));
    assert.ok(s.includes('FC_RESTORE_ERR'));
    assert.ok(s.includes('FreeCAD.open(snap)'));
    assert.ok(s.includes('snap = "/tmp/s.FCStd"'));
});

// ── scripts.js: femProbeScript ──
t('femProbe: 标记 + ccx/gmsh/home 探测', () => {
    const s = femProbeScript();
    assert.ok(s.includes('FC_FEM_PROBE'));
    assert.ok(s.includes('getHomePath'));
    assert.ok(s.includes('shutil.which'));
    assert.ok(s.includes('"ccx"'));
    assert.ok(s.includes('"gmsh"'));
});

// ── skill.js: parseSkillFrontmatter ──
t('skill: 解析 name/description/body', () => {
    const { meta, body } = parseSkillFrontmatter('---\nname: foo-bar\ndescription: hello\n---\nBODY');
    assert.equal(meta.name, 'foo-bar');
    assert.equal(meta.description, 'hello');
    assert.equal(body, 'BODY');
});
t('skill: 去引号', () => {
    const { meta } = parseSkillFrontmatter('---\nname: "foo"\n---\nx');
    assert.equal(meta.name, 'foo');
});
t('skill: 缩进续行合并', () => {
    const { meta } = parseSkillFrontmatter('---\ndesc: line1\n  line2\n---\nx');
    assert.equal(meta.desc, 'line1 line2');
});
t('skill: 无 frontmatter → 空 meta', () => {
    const { meta, body } = parseSkillFrontmatter('just text');
    assert.deepEqual(meta, {});
    assert.equal(body, 'just text');
});
t('skill: 真实 SKILL.md frontmatter 合法', () => {
    const raw = readFileSync(path.join(here, '..', 'skills', 'freecad-modeling', 'SKILL.md'), 'utf8');
    const { meta } = parseSkillFrontmatter(raw);
    assert.equal(meta.name, 'freecad-modeling');
    assert.ok(meta.description && meta.description.length > 0);
});

// ── 汇总 ──
console.log('');
console.log('UNIT: ' + String(passed) + ' passed, ' + String(failures.length) + ' failed');
if (failures.length) {
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('UNIT_DONE');
process.exit(0);