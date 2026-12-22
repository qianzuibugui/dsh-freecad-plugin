/**
 * lib/envelope.js 统一回执信封断言（含异步 guard 信封）
 * （自 tests/unit.mjs 拆出——断言正文逐字未动；t / ta 由 ../_harness.mjs 提供）
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScript, exportScript, snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript, techDrawScript, techDrawDimensionScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript, measureScript, assemblyScript, enclosureScript } from '../../lib/scripts.js';
import { parseSkillFrontmatter, readBundledSkill } from '../../lib/skill.js';
import { losslessSanitize, guardToolExecute, capText } from '../../lib/sanitize.js';
import { findPython, pingDaemons, createUtf8Stream, __test as rpcTest } from '../../lib/rpc.js';
import { probePort, freecadExeCandidates, findFreeCADExe, formatLaunchReport, addonDirCandidates, detectAddonDir, isLegacyAddonDir } from '../../lib/launch.js';
import { applyEnvelope, classifyReceipt, rpcFailCode, CODES, isKnownCode } from '../../lib/envelope.js';
import { ok, fail } from '../../lib/receipt.js';
import { createToolSpecs, __internals, TOOL_ORDER } from '../../lib/tool-specs.js';
import { validateEnclosureArgs } from '../../lib/enclosure-args.js';
import { buildCapabilityMatrix, formatCapabilityMatrix, EXPORT_FORMATS, ADDON_WRITE_TOOLS } from '../../lib/capabilities.js';
import { WRITE_TOOLS as MANIFEST_WRITE_TOOLS } from '../../lib/manifest.js';
import { HEADLESS_MARKER, parseHeadlessMarker, buildHeadlessScript, freecadCmdCandidates, findFreecadCmd, __resetFreecadCmdCache, probeFreecadCmd, headlessRun, headlessFailCode } from '../../lib/headless.js';
import { diagnoseSetup, SETUP_MIN_NODE_MAJOR } from '../../lib/setup-doctor.js';
import { probeFemToolchain, createFemProbeCache, FEM_PROBE_TTL_MS } from '../../lib/tools/_fem-probe.js';
import { verifyManifest, sha256File, md5File } from '../../lib/deliver-integrity.js';
import { validateCamArgs, CAM_FEED_DEFAULTS } from '../../lib/cam-args.js';
import { camScript } from '../../lib/scripts/cam.js';
import { parseExecMarker } from '../../lib/tools/_shared.js';
import { createEnv } from '../../lib/tools/_env.js';
import { num as scriptNum, fcPrelude } from '../../lib/scripts/_shared.js';
import { planCleanOut, cleanOut } from '../../scripts/clean-out.mjs';
import net from 'node:net';
import { t, ta } from '../_harness.mjs';
// 与原 unit.mjs 的 here 语义对齐（指向 tests/ 目录）：模块挪到 tests/unit/ 后多退一级
const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── envelope.js: 统一回执信封（v2.1.0）──
t('envelope: 基本分类（成功 / INVALID_ARGS / RPC_*）', () => {
    assert.deepEqual(classifyReceipt('fc-export', '✓ 导出完成 [step]\npath: x.step'), { ok: true, code: 'OK' });
    assert.deepEqual(classifyReceipt('fc-export', '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-export', '✗ path 后缀与 format=step 不一致: x.glb'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-obj-create', '✗ doc_name / name / type 都必填。'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-rt-do', '✗ code 为空，没执行任何东西。'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-health', '✗ FreeCAD RPC 不可达（127.0.0.1:9875）— refused'), { ok: false, code: 'RPC_UNREACHABLE' });
    assert.deepEqual(classifyReceipt('fc-rt-do', '✗ execute_code 调用失败：boom'), { ok: false, code: 'RPC_FAILED' });
    assert.deepEqual(classifyReceipt('fc-rt-do', '✗ RuntimeError: bad shape'), { ok: false, code: 'EXEC_FAILED' });
});
t('envelope: 质检结论 AUDIT_* / MESH_*（调用成功 + 结论码）', () => {
    assert.deepEqual(classifyReceipt('fc-audit', '…\n总体: PASS（全部为有效实体）'), { ok: true, code: 'AUDIT_PASS' });
    assert.deepEqual(classifyReceipt('fc-audit', '…\n总体: WARN（1 个非实体对象）'), { ok: true, code: 'AUDIT_WARN' });
    assert.deepEqual(classifyReceipt('fc-audit', '…\n总体: FAIL（1 个对象无效）'), { ok: false, code: 'AUDIT_FAIL' });
    assert.deepEqual(classifyReceipt('fc-audit-mesh', '✓ 网格体检 PASS（1/1 个 PASS）'), { ok: true, code: 'MESH_PASS' });
    assert.deepEqual(classifyReceipt('fc-audit-mesh', '⚠ 网格体检 FAIL（0/1 个 PASS）'), { ok: false, code: 'MESH_FAIL' });
});
t('envelope: SKETCH_* / LAUNCH_* 各状态', () => {
    assert.equal(classifyReceipt('fc-sketch', '⚠ fc_sketch Sketch · 欠约束（DoF 4）· solve 0').code, 'SKETCH_UNDERCONSTRAINED');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 过约束（solve -4）· DoF 0').code, 'SKETCH_OVERCONSTRAINED');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 冲突约束（solve -3）· DoF 0').code, 'SKETCH_CONFLICT');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 冗余约束（solve -2）· DoF 0').code, 'SKETCH_REDUNDANT');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 畸形约束（solve -5）· DoF 0').code, 'SKETCH_MALFORMED');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 求解错误（solve -1）· DoF 0').code, 'SKETCH_SOLVE_ERROR');
    assert.equal(classifyReceipt('fc-launch', '✓ FreeCAD 已在运行且 addon RPC 就绪（127.0.0.1:9875）').code, 'LAUNCH_READY');
    assert.equal(classifyReceipt('fc-launch', '✓ FreeCAD 已启动，addon RPC 就绪（127.0.0.1:9875）· PID 7').code, 'LAUNCHED_READY');
    assert.equal(classifyReceipt('fc-launch', '✗ FreeCAD 未运行（127.0.0.1:9875 无监听）。').code, 'LAUNCH_NOT_RUNNING');
    assert.equal(classifyReceipt('fc-launch', '⚠ 127.0.0.1:9875 有进程监听，但 addon RPC 不应答。').code, 'LAUNCH_PORT_SILENT');
    assert.equal(classifyReceipt('fc-launch', '✗ 无法启动：未检测到 FreeCAD.exe。').code, 'LAUNCH_EXE_NOT_FOUND');
    assert.equal(classifyReceipt('fc-launch', '✗ 拉起失败：spawn FreeCAD.exe 出错（x）。').code, 'LAUNCH_SPAWN_FAILED');
    assert.equal(classifyReceipt('fc-launch', '✗ FreeCAD 进程已拉起（PID 7）但 127.0.0.1:9875 在 60s 内未监听。').code, 'LAUNCH_TIMEOUT');
});
t('envelope: 空状态 / NO_RECEIPT / 解析失败 / 领域失败 / 事务阻塞', () => {
    assert.deepEqual(classifyReceipt('fc-scene-info', '没有打开的 FreeCAD 文档。先 fc_rt_do ...'), { ok: true, code: 'NO_DOCUMENTS' });
    assert.deepEqual(classifyReceipt('fc-audit', '没有带 Shape 的对象可体检（文档是空的？）。'), { ok: true, code: 'NO_SHAPES' });
    assert.deepEqual(classifyReceipt('fc-audit-mesh', '没有可体检的网格（文档里没有带 Shape / Mesh 的对象？）'), { ok: true, code: 'NO_MESH' });
    assert.deepEqual(classifyReceipt('fc-parts-list', '零件库：未安装或为空（x 下无 .FCStd）。'), { ok: true, code: 'NO_PARTS' });
    assert.deepEqual(classifyReceipt('fc-rt-job', '没有异步任务（无运行中，也无最近历史）。'), { ok: true, code: 'NO_JOBS' });
    assert.deepEqual(classifyReceipt('fc-task-status', '没有最近任务历史（FreeCAD 退出即清空）。'), { ok: true, code: 'NO_TASKS' });
    assert.equal(classifyReceipt('fc-export', '✗ export 没有产出回执（exec 可能报错）：x').code, 'NO_RECEIPT');
    assert.equal(classifyReceipt('fc-export', '✗ export 回执解析失败：bad').code, 'RECEIPT_PARSE_FAILED');
    assert.equal(classifyReceipt('fc-export', '✗ 文档不存在').code, 'EXPORT_FAILED');
    assert.equal(classifyReceipt('fc-fem-run', '✗ 求解失败: no ccx').code, 'FEM_FAILED');
    assert.equal(classifyReceipt('fc-obj-create', '✗ 创建失败: bad type\nmutation: rolled_back').code, 'OBJECT_FAILED');
    assert.equal(classifyReceipt('fc-spreadsheet', '⚠ fc_spreadsheet Sheet · cells 1 · range A1..A1 · state ok').code, 'SPREADSHEET_FAILED');
    assert.equal(classifyReceipt('fc-partdesign', '✗ fc_partdesign Body · valid false · solids 0 · volume -').code, 'SHAPE_INVALID');
    assert.equal(classifyReceipt('fc-comment-create', '✗ 未知注释错误').code, 'COMMENT_FAILED');
    assert.equal(classifyReceipt('fc-comment-create', '✗ RESTRICTED_MODE: blocked').code, 'RESTRICTED_MODE');
    assert.equal(classifyReceipt('fc-comment-update', '✗ Finish the current document transaction before changing comments').code, 'TRANSACTION_BLOCKED');
    assert.equal(classifyReceipt('fc-rt-do', '✗ timeout · mutation: still_running · task_id: 12').code, 'TIMEOUT_STILL_RUNNING');
});
t('envelope: 分类结果都在 CODES 目录里且 ok 一致', () => {
    const samples = [
        ['fc-export', '✓ 导出完成 [step]'],
        ['fc-export', '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）'],
        ['fc-health', '✗ FreeCAD RPC 不可达（127.0.0.1:9875）— refused'],
        ['fc-audit', '…\n总体: WARN（1 个非实体对象）'],
        ['fc-audit-mesh', '⚠ 网格体检 FAIL（0/1 个 PASS）'],
        ['fc-sketch', '⚠ fc_sketch Sketch · 欠约束（DoF 4）· solve 0'],
        ['fc-launch', '✓ FreeCAD 已在运行且 addon RPC 就绪（127.0.0.1:9875）'],
        ['fc-scene-info', '没有打开的 FreeCAD 文档。'],
        ['fc-rt-do', '✗ timeout · mutation: still_running · task_id: 12'],
        ['fc-export', '✗ export 没有产出回执（exec 可能报错）：x'],
        ['fc-comment-update', '✗ Finish the current document transaction before changing comments'],
    ];
    for (const [key, text] of samples) {
        const c = classifyReceipt(key, text);
        assert.ok(isKnownCode(c.code), 'unknown code ' + c.code);
        assert.equal(CODES[c.code].ok, c.ok, c.code + ' ok 与目录不一致');
    }
    assert.equal(isKnownCode('NOT_A_CODE'), false);
});
t('envelope: lib/tools 与 tool-specs 里所有字面量结果码都在 CODES 码表里（含 ok()/fail() 显式声明）', () => {
    const toolsDir = path.join(here, '..', 'lib', 'tools');
    const sources = readdirSync(toolsDir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(path.join(toolsDir, f), 'utf8'));
    sources.push(readFileSync(path.join(here, '..', 'lib', 'tool-specs.js'), 'utf8'));
    const found = new Set();
    for (const src of sources) {
        for (const m of src.matchAll(/(?:ok|fail)\('([A-Z][A-Z0-9_]*)'/g))
            found.add(m[1]);
        for (const line of src.split(/\r?\n/)) {
            if (!/\bcode\s*:/.test(line))
                continue;
            for (const m of line.matchAll(/'([A-Z][A-Z0-9_]*)'/g))
                found.add(m[1]);
        }
    }
    assert.ok(found.size > 0, '没有从 lib/tools 抓到任何字面量 code');
    for (const c of found)
        assert.ok(isKnownCode(c), 'lib/tools 的字面量 code 不在 CODES 码表: ' + c);
    for (const c of ['SCRIPT_FAILED', 'AUDIT_PASS', 'EXPORT_VERIFY_FAILED', 'TIMEOUT_STILL_RUNNING', 'NO_SELECTION'])
        assert.ok(found.has(c), '应抓到显式码 ' + c);
});
t('envelope v2.11.0: 16 个工具族模块不再用裸 { text } 返回（全部经 ok()/fail() 显式声明 ok/code）', () => {
    const toolsDir = path.join(here, '..', 'lib', 'tools');
    const family = readdirSync(toolsDir).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
    assert.equal(family.length, 16, '工具族模块数=' + family.length);
    for (const f of family) {
        const src = readFileSync(path.join(toolsDir, f), 'utf8');
        assert.equal(/return\s*\{\s*text\s*:/.test(src), false, f + ' 仍有裸 { text } 返回');
        assert.ok(/\b(ok|fail)\(/.test(src), f + ' 应使用 ok()/fail()');
    }
});
t('receipt v2.11.0: ok()/fail() 显式构造信封并校验码表语义', () => {
    assert.deepEqual(ok('AUDIT_WARN', 'text'), { text: 'text', ok: true, code: 'AUDIT_WARN' });
    assert.deepEqual(fail('INVALID_ARGS', 'bad', { details: { x: 1 } }), { text: 'bad', ok: false, code: 'INVALID_ARGS', details: { x: 1 } });
    assert.throws(() => ok('NOT_A_CODE', 'x'), /未知结果码/);
    assert.throws(() => ok('INVALID_ARGS', 'x'), /语义/);
    assert.throws(() => fail('AUDIT_PASS', 'x'), /语义/);
});
t('envelope v2.11.0: applyEnvelope 尊重显式 code（不再靠文本正则猜）；显式 details 优先', () => {
    // 文本里带「为空」也必须是显式声明的成功码
    const okv = applyEnvelope('fc-export', { text: '说明：参数为空也可以', ok: true, code: 'OK' });
    assert.equal(okv.ok, true);
    assert.equal(okv.code, 'OK');
    const fv = applyEnvelope('fc-export', { text: '✗ 某些未知失败', ok: false, code: 'EXPORT_FAILED', details: { reason: 'x' } });
    assert.equal(fv.code, 'EXPORT_FAILED');
    assert.equal(fv.error.code, 'EXPORT_FAILED');
    assert.equal(fv.error.details.reason, 'x');
    assert.equal('details' in fv, false, 'details 应并入 error.details 而非留在顶层');
    // rpcFailCode: connection → RPC_UNREACHABLE，其余 → RPC_FAILED
    assert.equal(rpcFailCode({ ok: false, kind: 'connection', error: 'x' }), 'RPC_UNREACHABLE');
    assert.equal(rpcFailCode({ ok: false, kind: 'timeout', error: 'x' }), 'RPC_FAILED');
    assert.equal(rpcFailCode({ ok: false, kind: 'fault', error: 'x' }), 'RPC_FAILED');
});
t('envelope v2.11.0: sketchVerdict 覆盖 solve 0 / -1..-5 / 未知；commentFailCode 覆盖三类失败', () => {
    assert.deepEqual(__internals.sketchVerdict({ solve: 0, dof: 0, fully_constrained: true }), { ok: true, code: 'OK' });
    assert.deepEqual(__internals.sketchVerdict({ solve: 0, dof: 3, fully_constrained: false }), { ok: true, code: 'SKETCH_UNDERCONSTRAINED' });
    assert.equal(__internals.sketchVerdict({ solve: -4, dof: 0 }).code, 'SKETCH_OVERCONSTRAINED');
    assert.equal(__internals.sketchVerdict({ solve: -3, dof: 0 }).code, 'SKETCH_CONFLICT');
    assert.equal(__internals.sketchVerdict({ solve: -2, dof: 0 }).code, 'SKETCH_REDUNDANT');
    assert.equal(__internals.sketchVerdict({ solve: -5, dof: 0 }).code, 'SKETCH_MALFORMED');
    assert.equal(__internals.sketchVerdict({ solve: -1, dof: 0 }).code, 'SKETCH_SOLVE_ERROR');
    assert.equal(__internals.sketchVerdict({ solve: 9, dof: 0 }).ok, false);
    assert.equal(__internals.commentFailCode({}, { error: 'RESTRICTED_MODE: blocked' }), 'RESTRICTED_MODE');
    assert.equal(__internals.commentFailCode({}, { error: 'Finish the current document transaction' }), 'TRANSACTION_BLOCKED');
    assert.equal(__internals.commentFailCode({}, { error: 'boom' }), 'COMMENT_FAILED');
});
t('envelope: fc_headless 的 kind → HEADLESS_* 全在码表里（未知 kind 折成 HEADLESS_INTERNAL）', () => {
    for (const kind of ['channel', 'timeout', 'no_result', 'spawn', 'internal'])
        assert.ok(isKnownCode(headlessFailCode(kind)), kind + ' → ' + headlessFailCode(kind));
    assert.equal(headlessFailCode('channel'), 'HEADLESS_CHANNEL');
    assert.equal(headlessFailCode('no_result'), 'HEADLESS_NO_RESULT');
    assert.equal(headlessFailCode('some_future_kind'), 'HEADLESS_INTERNAL');
});
t('envelope: applyEnvelope 不改 text / 保留 image / 失败带 error / 不改入参', () => {
    const v = { text: '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）', image: { attachmentId: 'a' } };
    const out = applyEnvelope('fc-export', v);
    assert.equal(out.ok, false);
    assert.equal(out.code, 'INVALID_ARGS');
    assert.equal(out.error.code, 'INVALID_ARGS');
    assert.ok(out.error.message.includes('format 只支持'));
    assert.equal(out.text, v.text);
    assert.deepEqual(out.image, v.image);
    assert.equal(v.ok, undefined, '不得修改入参');
});
t('envelope: applyEnvelope 成功回执无 error / code=OK', () => {
    const out = applyEnvelope('fc-export', { text: '✓ 导出完成 [step]' });
    assert.equal(out.ok, true);
    assert.equal(out.code, 'OK');
    assert.equal('error' in out, false);
});
t('envelope: applyEnvelope details 抠 task_id / solve / dof / mutation', () => {
    const a = applyEnvelope('fc-rt-do', { text: '✗ timeout · mutation: still_running · task_id: 42' });
    assert.equal(a.error.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(a.error.details.task_id, '42');
    assert.equal(a.error.details.mutation_outcome, 'still_running');
    const b = applyEnvelope('fc-sketch', { text: '✗ fc_sketch S · 过约束（solve -4）· DoF 0' });
    assert.equal(b.error.details.solve, -4);
    assert.equal(b.error.details.dof, 0);
});
t('envelope: applyEnvelope 非回执值原样返回 / override 优先', () => {
    assert.equal(applyEnvelope('fc-x', null), null);
    assert.deepEqual(applyEnvelope('fc-x', [1, 2]), [1, 2]);
    assert.deepEqual(applyEnvelope('fc-x', { noText: true }), { noText: true });
    const forced = applyEnvelope('fc-export', { text: '✗ whatever' }, { ok: false, code: 'TOOL_INTERNAL_ERROR' });
    assert.equal(forced.code, 'TOOL_INTERNAL_ERROR');
    assert.equal(forced.error.code, 'TOOL_INTERNAL_ERROR');
});
ta('guard: 回执套上统一信封（ok / code / error）', async () => {
    const wrapped = guardToolExecute('fc-export', async () => ({ text: '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）' }));
    const v = await wrapped({}, {});
    assert.equal(v.ok, false);
    assert.equal(v.code, 'INVALID_ARGS');
    assert.equal(v.error.code, 'INVALID_ARGS');
    assert.ok(v.text.includes('format 只支持'));
});
ta('guard: 抛异常 → ok=false / code=TOOL_INTERNAL_ERROR', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
        const wrapped = guardToolExecute('fc-boom', async () => { throw new Error('kaboom'); });
        const v = await wrapped({}, {});
        assert.equal(v.ok, false);
        assert.equal(v.code, 'TOOL_INTERNAL_ERROR');
        assert.equal(v.error.code, 'TOOL_INTERNAL_ERROR');
        assert.ok(v.text.includes('kaboom'));
    }
    finally {
        console.error = origErr;
    }
});
t('renderOne: 模型可见文本追加 envelope 行（成功 / 失败），image 块保留', () => {
    const spec = createToolSpecs({ get: () => undefined }, {}).find((s) => s.spec.name === 'fc_export').spec;
    const failBlocks = spec.output.render({}, { text: '✗ format 只支持 x', ok: false, code: 'INVALID_ARGS', error: { code: 'INVALID_ARGS', message: 'x' } });
    assert.equal(failBlocks[0].type, 'text');
    assert.ok(failBlocks[0].text.includes('format 只支持 x'));
    assert.ok(failBlocks[0].text.includes('envelope: ok=false · code=INVALID_ARGS'));
    const okBlocks = spec.output.render({}, { text: '✓ 导出完成', ok: true, code: 'OK' });
    assert.ok(okBlocks[0].text.includes('envelope: ok=true · code=OK'));
    const imgBlocks = spec.output.render({}, { text: '✓ 图', ok: true, code: 'OK', image: { attachmentId: 'a', mediaType: 'image/png' } });
    assert.equal(imgBlocks.length, 2);
    assert.equal(imgBlocks[1].type, 'image');
});

t('export: 默认回读校验 + verify=false 可跳过', () => {
    const s = exportScript({ fmt: 'step' });
    assert.ok(s.includes('verify = True'));
    assert.ok(s.includes('_rb_verify(out, source)'));
    assert.ok(s.includes('Part.read(out)'));
    assert.ok(s.includes('Mesh.Mesh(out)'));
    assert.ok(s.includes('Import.insert(out, vd.Name)'));
    assert.ok(s.includes('volume_delta'));
    assert.ok(s.includes('bbox_delta'));
    assert.equal(s.includes('verify = False'), false);
    assert.ok(exportScript({ fmt: 'step', verify: false }).includes('verify = False'));
});
t('dry_run: 建模写工具都注入 dry_run + 克隆回滚（v3.0.1：spreadsheet/partdesign/assembly 走公共 _fc_dry_run；sketch 仍内联）', () => {
    const migrated = [
        ['spreadsheet', spreadsheetScript({ action: 'set', sheetName: 'S', cells: [{ cell: 'A1', value: '1' }], dryRun: true }), 'fc_spreadsheet_dry_', '_fc_dry_run(_ss_doc_obj', 'saveCopy(_ss_tmp)'],
        ['partdesign', partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sk', length: 1, dryRun: true }), 'fc_partdesign_dry_', '_fc_dry_run(_pd_doc_obj', 'saveCopy(_pd_tmp)'],
        ['assembly', assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Fixed', part1: 'A', part2: 'B', dryRun: true }), 'fc_assembly_dry_', '_fc_dry_run(_asm_doc_obj', 'saveCopy(_asm_tmp)'],
    ];
    for (const [name, s, marker, call, oldInline] of migrated) {
        assert.ok(s.includes('dry_run = True'), name);
        assert.ok(s.includes('def _fc_dry_run(doc, tmp_path, main):'), name + ' 公共助手应在前导里');
        assert.ok(s.includes(call), name + ' 克隆调用');
        assert.ok(s.includes(marker), name + ' temp marker');
        assert.ok(s.includes('dry_run"] = True'), name + ' result flag');
        assert.equal(s.includes(oldInline), false, name + ' 旧内联克隆样板应已收敛');
    }
    // sketch 未迁移（解析器与 dry_run 块保持内联原样）
    const sk = sketchScript({ action: 'add', sketchName: 'Sk', dryRun: true });
    assert.ok(sk.includes('dry_run = True'));
    assert.ok(sk.includes('saveCopy(_'), 'sketch saveCopy');
    assert.ok(sk.includes('FreeCAD.open(_'), 'sketch open');
    assert.ok(sk.includes('FreeCAD.closeDocument(_'), 'sketch close');
    assert.ok(sk.includes('FreeCAD.setActiveDocument('), 'sketch restore active');
    assert.ok(sk.includes('fc_sketch_dry_'), 'sketch temp marker');
    assert.ok(spreadsheetScript({}).includes('dry_run = False'));
    assert.ok(partDesignScript({}).includes('dry_run = False'));
    assert.ok(sketchScript({}).includes('dry_run = False'));
});
t('measure: 四种 action + 引用解析 + 标记', () => {
    const s = measureScript({ action: 'distance', a: 'Box.Face1', b: 'Box.Face2', docName: 'D' });
    assert.ok(s.includes('FC_MEASURE_JSON'));
    assert.ok(s.includes('FC_MEASURE_ERR'));
    assert.ok(s.includes('distToShape'));
    assert.ok(s.includes('tangentAt') && s.includes('normalAt'));
    assert.ok(s.includes('_ms_diam_edge') && s.includes('_ms_diam_face'));
    assert.ok(s.includes('common(shb)'));
    assert.ok(s.includes('tolerance'));
    assert.ok(s.includes('a_spec = "Box.Face1"'));
    assert.ok(s.includes('b_spec = "Box.Face2"'));
    assert.ok(measureScript({ action: 'interference', objects: ['A', 'B'], tolerance: 0.01 }).includes('object_specs = ["A","B"]'));
    assert.ok(measureScript({ action: 'interference', tolerance: 0.01 }).includes('tolerance = 0.01'));
});
t('measure: timeout 预算——默认 300s、显式放宽、上限 1800s、非法值拦截', () => {
    assert.equal(__internals.T.measure, 1830000);
    const d = __internals.resolveMeasureTimeout(undefined);
    assert.equal(d.seconds, 300);
    assert.equal(d.rpcMs, 315000);
    const m = __internals.resolveMeasureTimeout(600);
    assert.equal(m.seconds, 600);
    assert.equal(m.rpcMs, 615000);
    const hi = __internals.resolveMeasureTimeout(99999);
    assert.equal(hi.seconds, 1800);
    assert.equal(hi.rpcMs, 1815000);
    assert.ok(__internals.resolveMeasureTimeout(0).error.includes('timeout'));
    assert.ok(__internals.resolveMeasureTimeout('abc').error.includes('timeout'));
});
