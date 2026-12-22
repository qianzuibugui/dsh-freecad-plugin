/**
 * validateEnclosureArgs host 参数校验 + FEM 探测 TTL 缓存断言（含异步）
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

// ── enclosure-args.js: host 参数校验（v2.7.0）──
t('enclosure-args: rpi4b 预设通过校验并展开全部默认值', () => {
    const v = validateEnclosureArgs({}, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(v.error, undefined, v.error);
    const x = v.value;
    assert.equal(x.boardW, 85);
    assert.equal(x.boardH, 56);
    assert.equal(x.boardT, 1.5);
    assert.equal(x.pitchX, 58);
    assert.equal(x.pitchY, 49);
    assert.equal(x.mountDia, 2.7);
    assert.equal(x.cavZ, 27);
    assert.equal(x.wall, 2.4);
    assert.equal(x.floor, 2.4);
    assert.equal(x.clearance, 0.5);
    assert.equal(x.standoffH, 5);
    assert.equal(x.standoffOd, 6);
    assert.equal(x.pilotDia, 2.2);
    assert.equal(x.snapGap, 0.8);
    assert.equal(x.snapHook, 2);
    assert.equal(x.snapLip, 0.5);
    assert.equal(x.snapLeadIn, 1);
    assert.equal(x.cornerRadius, 2.4);
    assert.equal(x.seamChamfer, 0.5);
    assert.equal(x.portClearance, 0.4);
    assert.equal(x.portFillet, 0.8);
    assert.equal(x.portChamfer, 0.4);
    assert.equal(x.notchWidth, 8);
    assert.equal(x.notchHeight, 1.2);
    assert.equal(x.closure, 'snap');
    assert.equal(x.snapSides, 'auto');
    assert.equal(x.fingerNotch, true);
    assert.deepEqual(x.ports, __internals.BOARD_PRESETS.rpi4b.ports);
});
t('enclosure-args: 显式参数优先 + 数字字符串 + ports JSON + 大小写/分号规范化', () => {
    const v = validateEnclosureArgs({
        board: 'zero2w', board_w: '70', cav_z: '18',
        ports: '{"front":[["USBC",11.5]]}',
        closure: 'press', snap_sides: ' left ; right , left ', finger_notch: false,
    }, __internals.BOARD_PRESETS.zero2w);
    assert.equal(v.error, undefined, v.error);
    assert.equal(v.value.board, 'zero2w');
    assert.equal(v.value.boardW, 70);
    assert.equal(v.value.cavZ, 18);
    assert.equal(v.value.closure, 'press');
    assert.equal(v.value.snapSides, 'left,right');
    assert.equal(v.value.fingerNotch, false);
    assert.deepEqual(v.value.ports, { front: [['usbc', 11.5]] });
});
t('enclosure-args: 无预设时只要求四个板参，其余落默认值', () => {
    const v = validateEnclosureArgs({ board_w: 40, board_h: 30, mount_pitch_x: 25, mount_pitch_y: 20 });
    assert.equal(v.error, undefined, v.error);
    assert.equal(v.value.board, '');
    assert.equal(v.value.boardT, 1.5);
    assert.equal(v.value.inset, 3.5);
    assert.equal(v.value.mountDia, 2.75);
    assert.equal(v.value.wall, 2.4);
    assert.equal(v.value.cavZ, 16);
    assert.equal(v.value.snapSides, 'auto');
    assert.deepEqual(v.value.ports, {});
});
t('enclosure-args: 数值必须有限为正（负数 / 0 / NaN / Infinity / 布尔 / 空串 / 非数字串）', () => {
    for (const bad of [-1, 0, NaN, Infinity, -Infinity, true, false, '', '   ', 'abc', [], {}]) {
        const v = validateEnclosureArgs({ wall: bad }, __internals.BOARD_PRESETS.rpi4b);
        assert.ok(v.error && v.error.includes('wall'), 'wall=' + String(bad) + ' → ' + JSON.stringify(v));
    }
});
t('enclosure-args: 描述为「0 = 关闭」的五个参数允许 0，其他参数不接受 0', () => {
    const v = validateEnclosureArgs({
        corner_radius: 0, seam_chamfer: '0', port_clearance: 0, port_fillet: 0, port_chamfer: 0,
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(v.error, undefined, v.error);
    assert.equal(v.value.cornerRadius, 0);
    assert.equal(v.value.seamChamfer, 0);
    assert.equal(v.value.portClearance, 0);
    assert.equal(v.value.portFillet, 0);
    assert.equal(v.value.portChamfer, 0);
    const bad = validateEnclosureArgs({ wall: 0 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(bad.error && bad.error.includes('wall'), bad.error);
});
t('enclosure-args: 结构关系 —— 底孔 < 铜柱外径，安装孔不越板边', () => {
    const a = validateEnclosureArgs({ pilot_dia: 6, standoff_od: 6 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(a.error && a.error.includes('pilot_dia 必须 < standoff_od'), a.error);
    const b = validateEnclosureArgs({ mount_inset: 1, mount_dia: 2.75 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(b.error && b.error.includes('安装孔越界'), b.error);
    const c = validateEnclosureArgs({ mount_pitch_x: 90 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('安装孔越界'), c.error);
    const d = validateEnclosureArgs({ mount_pitch_y: 60 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(d.error && d.error.includes('安装孔越界'), d.error);
});
t('enclosure-args: ports 形状错误（JSON / 对象 / 边名 / 数组 / 两元组 / 类型 / 位置）', () => {
    const cases = [
        ['not json', 'ports 不是合法 JSON'],
        [[], 'ports 必须是对象'],
        [{ top: [] }, '不认识的边'],
        [{ front: 'usbc' }, 'ports.front 必须是数组'],
        [{ front: [['usbc']] }, '需要 [type, pos] 两元数组'],
        [{ front: [['blueray', 10]] }, '不认识的接口类型'],
        [{ front: [['usbc', 'x']] }, '位置必须是有限数值'],
        [{ front: [['usbc', true]] }, '位置必须是有限数值'],
    ];
    for (const [ports, needle] of cases) {
        const v = validateEnclosureArgs({ ports }, __internals.BOARD_PRESETS.rpi4b);
        assert.ok(v.error && v.error.includes(needle), JSON.stringify(ports) + ' → ' + JSON.stringify(v));
    }
});
t('enclosure-args: 接口开窗越界（长边量 board_w、短边量 board_h）与同边重叠', () => {
    const a = validateEnclosureArgs({ ports: { front: [['usbc', 2]] } }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(a.error && a.error.includes('接口开窗越界'), a.error);
    const b = validateEnclosureArgs({ ports: { right: [['eth', 5]] } }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(b.error && b.error.includes('接口开窗越界'), b.error);
    const c = validateEnclosureArgs({
        ports: { front: [['usbc', 10], ['hdmi', 13]] },
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('接口开窗重叠'), c.error);
});
t('enclosure-args: 相邻接口开窗刚好贴边不算重叠', () => {
    const v = validateEnclosureArgs({
        ports: { front: [['usbc', 10], ['hdmi', 18.75]] },
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(v.error, undefined, v.error);
    assert.deepEqual(v.value.ports.front, [['usbc', 10], ['hdmi', 18.75]]);
});
t('enclosure-args: snap_sides 规范化 + 空 / 非法值', () => {
    const a = validateEnclosureArgs({ snap_sides: ' left ; right , left ' }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(a.error, undefined, a.error);
    assert.equal(a.value.snapSides, 'left,right');
    assert.equal(validateEnclosureArgs({}, __internals.BOARD_PRESETS.rpi4b).value.snapSides, 'auto');
    assert.equal(validateEnclosureArgs({ snap_sides: 'AUTO' }, __internals.BOARD_PRESETS.rpi4b).value.snapSides, 'auto');
    assert.equal(validateEnclosureArgs({ snap_sides: '' }, __internals.BOARD_PRESETS.rpi4b).value.snapSides, 'auto');
    const b = validateEnclosureArgs({ snap_sides: 'left,diagonal' }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(b.error && b.error.includes('不认识的卡扣边'), b.error);
    const c = validateEnclosureArgs({ snap_sides: ' , ' }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('snap_sides 不能为空'), c.error);
});
t('enclosure-args: snap 窗口带与接口带冲突 → 明确建议加大 cav_z；press 不受限', () => {
    const c = validateEnclosureArgs({ cav_z: 12 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('snap_sides 与接口带冲突'), c.error);
    assert.ok(c.error.includes('加大 cav_z'), c.error);
    assert.ok(c.error.includes('建议 ≥'), c.error);
    const p = validateEnclosureArgs({ cav_z: 12, closure: 'press' }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(p.error, undefined, p.error);
    const n = validateEnclosureArgs({ cav_z: 12, ports: {} }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(n.error, undefined, n.error);
});
t('enclosure-args: 缺板参时列出缺失项，错误可累计', () => {
    const m = validateEnclosureArgs({ board_w: 85 }, null);
    assert.ok(m.error && m.error.includes('需要 board 预设名'), m.error);
    for (const k of ['board_h', 'mount_pitch_x', 'mount_pitch_y'])
        assert.ok(m.error.includes(k), m.error);
    const n = validateEnclosureArgs(null);
    assert.ok(n.error && n.error.includes('board_w'), n.error);
    const multi = validateEnclosureArgs({
        wall: -1, floor: 0, ports: { top: [] },
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(multi.error.includes('wall') && multi.error.includes('floor') && multi.error.includes('不认识的边'), multi.error);
});
t('v2.7: invalidArgs 统一 INVALID_ARGS + ✗ 前缀', () => {
    const a = __internals.invalidArgs('bad arg');
    assert.equal(a.ok, false);
    assert.equal(a.code, 'INVALID_ARGS');
    assert.equal(a.text, '✗ bad arg');
    assert.equal(__internals.invalidArgs('✗ already').text, '✗ already');
});
t('v2.7: stillRunningResult 保留 task_id，指引 fc_task_status 而不是重发', () => {
    assert.equal(__internals.stillRunningResult('fc_sketch', { mutation_outcome: 'completed' }), null);
    assert.equal(__internals.stillRunningResult('fc_sketch', null), null);
    const a = __internals.stillRunningResult('fc_sketch', {
        mutation_outcome: 'still_running', task_id: 'fc:12', error: 'GUI dispatch timed out',
    });
    assert.equal(a.ok, false);
    assert.equal(a.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(a.task_id, 'fc:12');
    assert.ok(a.text.includes('task_id: fc:12'), a.text);
    assert.ok(a.text.includes('fc_task_status'), a.text);
    assert.ok(a.text.includes('不要直接重发'), a.text);
    assert.ok(a.text.includes('GUI dispatch timed out'), a.text);
    const b = __internals.stillRunningResult('fc_measure', { mutation_outcome: 'still_running' });
    assert.equal(b.ok, false);
    assert.equal(b.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(Object.prototype.hasOwnProperty.call(b, 'task_id'), false);
    assert.ok(b.text.includes('fc_task_status'), b.text);
});
t('v2.7: resolveExecTimeout 默认 300s / 显式值 / 上限 1800s / 非法值', () => {
    assert.deepEqual(__internals.resolveExecTimeout(), { seconds: 300, rpcMs: 315000 });
    assert.deepEqual(__internals.resolveExecTimeout(undefined, 60), { seconds: 60, rpcMs: 75000 });
    assert.deepEqual(__internals.resolveExecTimeout('600'), { seconds: 600, rpcMs: 615000 });
    assert.deepEqual(__internals.resolveExecTimeout(9999), { seconds: 1800, rpcMs: 1815000 });
    assert.deepEqual(__internals.resolveMeasureTimeout(600), { seconds: 600, rpcMs: 615000 });
    for (const bad of [0, -5, NaN, Infinity, -Infinity, true, false, '', '  ', 'abc', [], {}]) {
        const r = __internals.resolveExecTimeout(bad);
        assert.ok(r.error && r.error.includes('timeout'), 'timeout=' + String(bad) + ' → ' + JSON.stringify(r));
    }
});
t('v2.7: createUtf8Stream 跨 chunk 保留未完成字节（中文 / 符号 / 4 字节 emoji）', () => {
    const text = '中文 ✓ 😀 结束';
    let out = '';
    const s = createUtf8Stream((t) => { out += t; });
    for (const byte of Buffer.from(text, 'utf8'))
        s.write(Buffer.from([byte]));
    s.end();
    assert.equal(out, text);
    assert.equal(out.includes('\uFFFD'), false);
});
t('v2.7: createUtf8Stream 明确拆开单个中文字符 + 字符串 chunk 透传', () => {
    const bytes = Buffer.from('中', 'utf8');
    let out = '';
    const s = createUtf8Stream((t) => { out += t; });
    s.write(bytes.subarray(0, 1));
    assert.equal(out, '', '不完整字节不应提前产出替换字符');
    s.write(bytes.subarray(1));
    assert.equal(out, '中');
    s.write('A');
    assert.equal(out, '中A');
    s.end();
    assert.equal(out, '中A');
});
t('enclosure v2.6.1: 判据收紧 —— mesh 纳入 self_int / holes 要 4 孔 / snap 逐边 / fit 实测间隙 + z 净空', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_fit_check(base, lid, info):'));
    assert.ok(s.includes('def _enc_gap(base, side):'));
    assert.ok(s.includes('def _enc_mesh_pass(m):'));
    assert.ok(s.includes('not m["self_int"]'), 'mesh pass 应纳入 self_int');
    assert.ok(s.includes('not m["invalid_points"]') && s.includes('not m["corrupted_facets"]'));
    assert.ok(s.includes('hm["n"] == 4'), 'holes 应要求 4 个安装孔');
    assert.ok(s.includes('centers_ok'));
    assert.ok(s.includes('all_sides_engaged'));
    assert.ok(s.includes('"per_side"'));
    assert.ok(s.includes('"z_clearance_mm"'));
    assert.ok(s.includes('"interference_mm3"'));
    assert.ok(s.includes('base.common(board_box).Volume'));
    assert.ok(s.includes('base.common(env_box).Volume'));
    assert.ok(s.includes('z_clear >= -1e-6'));
    assert.ok(s.includes('float(base.Volume) > 0'));
});
t('enclosure v2.6.1: _enc_main 包事务 + 回执返回实际对象名 + 失败回滚 + 重复调用 note', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('doc.openTransaction("fc_enclosure")'));
    assert.ok(s.includes('doc.commitTransaction()'));
    assert.ok(s.includes('doc.abortTransaction()'));
    assert.ok(s.includes('"name": nb.Name'));
    assert.ok(s.includes('"name": nl.Name'));
    assert.ok(s.includes('out["rolled_back"] = True'));
    assert.ok(s.includes('out["note"] ='));
});
t('enclosure v2.6.1: enclosureVerdict —— criteria → code 纯映射（含 press）', () => {
    const base = () => ({ criteria: { fit: { pass: true }, holes: { pass: true }, audit: { pass: true }, mesh: { pass: true } }, all_pass: true });
    assert.deepEqual(__internals.enclosureVerdict(base()), { ok: true, code: 'ENCLOSURE_PASS' });
    const v = (patch) => __internals.enclosureVerdict({ criteria: Object.assign(base().criteria, patch), all_pass: false });
    assert.equal(v({ fit: { pass: false } }).code, 'ENCLOSURE_FIT_FAILED');
    assert.equal(v({ holes: { pass: false } }).code, 'ENCLOSURE_FIT_FAILED');
    assert.equal(v({ snap: { pass: false } }).code, 'SNAP_NOT_ENGAGED');
    assert.equal(v({ press: { pass: false } }).code, 'ENCLOSURE_FIT_FAILED');
    assert.equal(v({ audit: { pass: false } }).code, 'ENCLOSURE_AUDIT_FAILED');
    assert.equal(v({ mesh: { pass: false } }).code, 'ENCLOSURE_MESH_FAILED');
    assert.equal(v({}).code, 'ENCLOSURE_FAILED');
});
t('capabilities: 全绿矩阵 + 工具状态', () => {
    const m = buildCapabilityMatrix({
        rpcOk: true,
        status: {
            gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
            script_execution: { state: 'idle' },
            async_jobs_running: [],
            access_policy: { mode: 'trusted' },
        },
        fem: { probed: true, ccx: 'ccx.exe', gmsh: 'gmsh.exe' },
        parts: { ok: true, count: 2 },
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        toolNames: ['fc_health', 'fc_rt_do', 'fc_rt_see', 'fc_fem_run', 'fc_parts_list', 'fc_part_insert', 'fc_launch', 'fc_export'],
    });
    assert.equal(m.rpc.state, 'ok');
    assert.equal(m.gui_dispatch.state, 'ok');
    assert.equal(m.sync_exec.state, 'ok');
    assert.equal(m.fem.state, 'ok');
    assert.equal(m.parts.state, 'ok');
    assert.equal(m.launch.state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_rt_see').state, 'unknown');
    assert.equal(m.summary.registered, 8);
    const text = formatCapabilityMatrix(m);
    assert.ok(text.includes('能力矩阵:'));
    assert.ok(text.includes('tools: 8 已注册'));
    assert.ok(text.includes('fc_rt_see(unknown)'));
    assert.deepEqual([...EXPORT_FORMATS], ['glb', 'step', 'stl', '3mf', 'iges', 'brep']);
});
t('capabilities: 缺失显式降级 / RPC 不可达', () => {
    const m = buildCapabilityMatrix({
        rpcOk: true,
        status: {
            gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
            script_execution: { state: 'idle' },
            async_jobs_running: [],
            access_policy: { mode: 'restricted' },
        },
        fem: { probed: true, ccx: 'ccx.exe', gmsh: null },
        parts: { ok: true, count: 0 },
        launch: { exe: null, addonDir: null },
        toolNames: ['fc_health', 'fc_rt_do', 'fc_fem_run', 'fc_parts_list', 'fc_part_insert', 'fc_launch'],
    });
    assert.equal(m.fem.state, 'degraded');
    assert.equal(m.parts.state, 'degraded');
    assert.equal(m.launch.state, 'unavailable');
    assert.equal(m.tools.find((x) => x.name === 'fc_rt_do').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_part_insert').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_parts_list').state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_launch').state, 'unavailable');
    const down = buildCapabilityMatrix({ rpcOk: false, rpcError: 'refused', toolNames: ['fc_health', 'fc_rt_do'] });
    assert.equal(down.rpc.state, 'unavailable');
    assert.equal(down.tools.find((x) => x.name === 'fc_health').state, 'ok');
    assert.equal(down.tools.find((x) => x.name === 'fc_rt_do').state, 'unavailable');
    assert.ok(formatCapabilityMatrix(down).includes('rpc: unavailable'));
});
t('capabilities v2.6.1: restricted 下 fc_enclosure 也 degraded（写工具分类不再漏）', () => {
    const names = ['fc_rt_do', 'fc_enclosure', 'fc_assembly', 'fc_sketch', 'fc_export', 'fc_techdraw_export', 'fc_techdraw_dimension'];
    const m = buildCapabilityMatrix({
        rpcOk: true,
        status: {
            gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
            script_execution: { state: 'idle' },
            async_jobs_running: [],
            access_policy: { mode: 'restricted' },
        },
        fem: { probed: true, ccx: 'ccx.exe', gmsh: 'gmsh.exe' },
        parts: { ok: true, count: 1 },
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        toolNames: names,
    });
    for (const n of names)
        assert.equal(m.tools.find((x) => x.name === n).state, 'degraded', n);
    // v2.10.0：恢复的 TechDraw 写工具同样走 restricted 降级。
    for (const n of ['fc_techdraw_export', 'fc_techdraw_dimension'])
        assert.equal(m.tools.find((x) => x.name === n).state, 'degraded', n);
});
t('capabilities v2.11.0 P2: ADDON_WRITE_TOOLS = manifest WRITE_TOOLS − fc_headless（命名与口径不再漂移）', () => {
    const diff = MANIFEST_WRITE_TOOLS.filter((n) => !ADDON_WRITE_TOOLS.has(n));
    assert.deepEqual(diff, ['fc_headless'], '只有 fc_headless 不经 addon：' + JSON.stringify(diff));
    for (const n of ADDON_WRITE_TOOLS)
        assert.ok(MANIFEST_WRITE_TOOLS.includes(n), n + ' 不在 manifest WRITE_TOOLS 里');
});
t('capabilities v2.11.0: restricted 下能力行与工具行同口径（export / fem / parts degraded；parts_list 仍只读 ok）', () => {
    const status = {
        gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
        script_execution: { state: 'idle' },
        async_jobs_running: [],
        access_policy: { mode: 'restricted' },
    };
    const facts = {
        rpcOk: true,
        status,
        fem: { probed: true, ccx: 'ccx.exe', gmsh: 'gmsh.exe' },
        parts: { ok: true, count: 2 },
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        headless: { found: true, path: 'freecadcmd.exe', source: 'test' },
        toolNames: ['fc_export', 'fc_fem_run', 'fc_parts_list', 'fc_part_insert', 'fc_health'],
    };
    const m = buildCapabilityMatrix(facts);
    assert.equal(m.export.state, 'degraded');
    assert.equal(m.fem.state, 'degraded');
    assert.equal(m.parts.state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_export').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_fem_run').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_part_insert').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_parts_list').state, 'ok');
    // trusted 同环境全部恢复 ok（能力行不被无故降级）
    const trusted = buildCapabilityMatrix({ ...facts, status: { ...status, access_policy: { mode: 'trusted' } } });
    assert.equal(trusted.export.state, 'ok');
    assert.equal(trusted.fem.state, 'ok');
    assert.equal(trusted.parts.state, 'ok');
    assert.equal(trusted.tools.find((x) => x.name === 'fc_export').state, 'ok');
    assert.equal(trusted.tools.find((x) => x.name === 'fc_fem_run').state, 'ok');
    assert.equal(trusted.tools.find((x) => x.name === 'fc_part_insert').state, 'ok');
});
ta('health v2.11.0: FEM 探测 TTL 缓存——命中不重复 execute_code、过期再探、失败不缓存、GUI 忙跳过', async () => {
    let now = 1000;
    let calls = 0;
    const status = { quiescent: true, gui_dispatch: { state: 'healthy' } };
    const rpcOk = async (method, args) => {
        calls++;
        assert.equal(method, 'execute_code');
        assert.ok(String(args[0]).includes('FC_FEM_PROBE'));
        return { ok: true, result: { success: true, output: 'FC_FEM_PROBE{"ccx":"C:/ccx.exe","gmsh":"C:/gmsh.exe"}' } };
    };
    const cache = createFemProbeCache(1000, () => now);
    assert.equal(cache.ttlMs, 1000);
    assert.equal(FEM_PROBE_TTL_MS, 5 * 60 * 1000);
    const a = await probeFemToolchain({ rpc: rpcOk, status, cache });
    assert.equal(a.fem.probed, true);
    assert.equal(a.fem.ccx, 'C:/ccx.exe');
    assert.ok(a.line.includes('ccx=C:/ccx.exe'));
    assert.equal(calls, 1);
    const b = await probeFemToolchain({ rpc: rpcOk, status, cache });
    assert.equal(calls, 1, 'TTL 内命中缓存，不应再调 execute_code');
    assert.equal(b.fem.cached, true);
    assert.ok(b.line.includes('gmsh=C:/gmsh.exe'));
    now += 1001;
    const c = await probeFemToolchain({ rpc: rpcOk, status, cache });
    assert.equal(calls, 2, 'TTL 过期后应重探');
    assert.equal(c.fem.cached, undefined);
    // GUI 忙：跳过 execute_code（不占 GUI 线程），且不写缓存
    let busyCalls = 0;
    const rpcBusy = async () => { busyCalls++; return { ok: true, result: {} }; };
    const busy = { quiescent: false, gui_dispatch: { state: 'healthy' } };
    const d = await probeFemToolchain({ rpc: rpcBusy, status: busy, cache: createFemProbeCache(1000, () => now) });
    assert.equal(busyCalls, 0);
    assert.equal(d.fem.probed, false);
    assert.ok(d.line.includes('跳过'));
    const stuck = { quiescent: true, gui_dispatch: { state: 'stuck' } };
    const e = await probeFemToolchain({ rpc: rpcBusy, status: stuck, cache: createFemProbeCache(1000, () => now) });
    assert.equal(busyCalls, 0);
    assert.equal(e.fem.probed, false);
    // 探测失败 / 无标记：不缓存，下次重试
    let failCalls = 0;
    const rpcFail = async () => { failCalls++; return { ok: false, kind: 'timeout', error: 'busy' }; };
    const c2 = createFemProbeCache(1000, () => now);
    const f1 = await probeFemToolchain({ rpc: rpcFail, status, cache: c2 });
    assert.equal(f1.fem.probed, false);
    assert.equal(c2.get(), null, '失败不应写缓存');
    await probeFemToolchain({ rpc: rpcFail, status, cache: c2 });
    assert.equal(failCalls, 2);
    const rpcNoMark = async () => ({ ok: true, result: { success: true, output: 'nothing' } });
    const f2 = await probeFemToolchain({ rpc: rpcNoMark, status, cache: createFemProbeCache(1000, () => now) });
    assert.equal(f2.fem.probed, false);
    assert.ok(f2.line.includes('无探测输出'));
});
t('capabilities v2.6.1: RPC down 时 fc_launch 用本地 launch 诊断，不落 unavailable', () => {
    const m = buildCapabilityMatrix({
        rpcOk: false, rpcError: 'refused',
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        toolNames: ['fc_health', 'fc_launch', 'fc_rt_do'],
    });
    assert.equal(m.launch.state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_launch').state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_rt_do').state, 'unavailable');
    const m2 = buildCapabilityMatrix({ rpcOk: false, rpcError: 'refused', launch: { exe: null, addonDir: null }, toolNames: ['fc_launch'] });
    assert.equal(m2.tools.find((x) => x.name === 'fc_launch').state, 'unavailable');
});
t('launch v2.6.1: addon 目录候选版本化优先，根目录只是 legacy fallback', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'fc-addon-'));
    const root2 = mkdtempSync(path.join(os.tmpdir(), 'fc-addon-legacy-'));
    const root3 = mkdtempSync(path.join(os.tmpdir(), 'fc-addon-multi-'));
    try {
        const legacy = path.join(root, 'FreeCAD', 'Mod', 'FreeCADMCP');
        const ver = path.join(root, 'FreeCAD', 'v26-3', 'Mod', 'FreeCADMCP');
        mkdirSync(legacy, { recursive: true });
        mkdirSync(ver, { recursive: true });
        const list = addonDirCandidates(root);
        assert.equal(list[0], ver, '版本化目录应排第一');
        assert.equal(list[list.length - 1], legacy, '根目录应排最后');
        assert.equal(detectAddonDir(root), ver);
        assert.equal(isLegacyAddonDir(ver), false);
        assert.equal(isLegacyAddonDir(legacy), true);
        const legacy2 = path.join(root2, 'FreeCAD', 'Mod', 'FreeCADMCP');
        mkdirSync(legacy2, { recursive: true });
        assert.equal(detectAddonDir(root2), legacy2);
        assert.ok(formatLaunchReport({ state: 'not_running', host: '127.0.0.1', port: 9875, exe: null, addonDir: legacy2 })
            .includes('旧根目录 fallback'));
        // 回归（v3.0.1）：多版本共存按数字排序——字典序会把 v9 排在 v26 前（'9' > '2'）。
        const v9 = path.join(root3, 'FreeCAD', 'v9', 'Mod', 'FreeCADMCP');
        const v26 = path.join(root3, 'FreeCAD', 'v26-3', 'Mod', 'FreeCADMCP');
        mkdirSync(v9, { recursive: true });
        mkdirSync(v26, { recursive: true });
        const multi = addonDirCandidates(root3);
        assert.equal(multi[0], v26, 'v26 应排在 v9 前（数字降序）');
        assert.equal(multi[1], v9);
        assert.equal(detectAddonDir(root3), v26);
    }
    finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(root2, { recursive: true, force: true });
        rmSync(root3, { recursive: true, force: true });
    }
});
t('envelope: 新码（导出回读 / 干涉 / 测量失败）', () => {
    assert.deepEqual(classifyReceipt('fc-export', '✗ 导出回读校验失败 [step]'), { ok: false, code: 'EXPORT_VERIFY_FAILED' });
    assert.deepEqual(classifyReceipt('fc-measure', '⚠ fc_measure interference · 检测到干涉'), { ok: false, code: 'INTERFERENCE_FOUND' });
    assert.deepEqual(classifyReceipt('fc-measure', '✗ 没有找到圆 / 圆弧 / 圆柱面（Box）'), { ok: false, code: 'MEASURE_FAILED' });
    for (const c of ['EXPORT_VERIFY_FAILED', 'INTERFERENCE_FOUND', 'MEASURE_FAILED'])
        assert.ok(isKnownCode(c), c);
});
t('render: 导出回读 / 测量 / dry-run 文案', () => {
    const ok = __internals.formatExportResult({
        path: 'x.step', format: 'step', bytes: 1, md5: 'm', doc: 'D', objects: ['B'],
        verify: { ok: true, reopened: true, exists: true, bytes: 1, valid: true, solids: 1, faces: 6,
            volume: 1, bbox: [1, 1, 1], volume_checked: true, volume_delta: 0, volume_ok: true,
            bbox_delta: 0, bbox_ok: true, source: { volume: 1, solids: 1, faces: 6, bbox: [1, 1, 1] } },
    });
    assert.ok(ok.includes('回读校验通过'));
    assert.ok(ok.includes('volume_delta=0'));
    assert.ok(ok.includes('bbox_delta=0'));
    const fail = __internals.formatExportResult({
        path: 'x.step', format: 'step', bytes: 1, md5: 'm', doc: 'D', objects: ['B'],
        verify: { ok: false, reopened: true, exists: true, bytes: 1, valid: false, solids: 0, faces: 0,
            volume: null, bbox: null, volume_checked: false, bbox_ok: null, error: 'bad' },
    });
    assert.ok(fail.startsWith('✗'));
    assert.ok(fail.includes('回读校验失败'));
    const dist = __internals.formatMeasureResult({ action: 'distance', a: 'A', b: 'B', distance_mm: 5, closest: [[[0, 0, 0], [5, 0, 0]]] });
    assert.ok(dist.includes('distance: 5 mm'));
    const inter = __internals.formatMeasureResult({
        action: 'interference', interferes: true, pair_count: 1, tolerance_mm3: 0.000001,
        pairs: [{ a: 'A', b: 'B', interferes: true, overlap_volume_mm3: 1, min_distance_mm: 0 }],
    });
    assert.ok(inter.startsWith('⚠'));
    assert.ok(inter.includes('检测到干涉'));
    const dry = __internals.formatPartDesignStatus({
        body: 'B', valid: true, solids: 1, volume: 1, faces: 6, area: 1, bbox: [1, 1, 1],
        tip: 'Pad', group: ['Pad'], dry_run: true,
    });
    assert.ok(dry.includes('dry_run: true'));
});
