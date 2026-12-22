/**
 * 工具面测试（无需 FreeCAD / 无需宿主进程）：验证 lib/tool-specs.js 的 createToolSpecs 产出。
 *
 * 为什么要有：tests/unit.mjs 只测脚本生成器，tests/e2e.mjs 只走 lib/scripts.js + lib/rpc.js。
 * 两者都绕过工具面——删掉 3 个工具注册时它们仍然全绿（v2.0.0 实测）。
 * 本测试把「注册了哪些工具、参数/回执契约是否完整、已移除工具是否真的不在」变成可失败的断言。
 *
 * 跑法：node tests/host.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToolSpecs, VERSION, T, BOARD_PRESETS } from '../lib/tool-specs.js';
import { CODES, isKnownCode } from '../lib/envelope.js';
import { sha256File } from '../lib/deliver-integrity.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const EXPECTED = [
    'fc_health', 'fc_scene_info', 'fc_rt_do', 'fc_rt_see', 'fc_audit', 'fc_export', 'fc_deliver',
    'fc_deliver_verify',
    'fc_rt_do_async', 'fc_rt_job', 'fc_obj_create', 'fc_obj_edit', 'fc_obj_delete', 'fc_obj_get',
    'fc_selection', 'fc_task_status', 'fc_snapshot', 'fc_restore', 'fc_fem_run', 'fc_parts_list',
    'fc_part_insert', 'fc_reload_document', 'fc_comment_create', 'fc_comment_list',
    'fc_comment_update', 'fc_comment_delete', 'fc_comment_confirm', 'fc_audit_mesh',
    'fc_mesh_repair', 'fc_sketch', 'fc_spreadsheet', 'fc_partdesign', 'fc_measure', 'fc_launch', 'fc_assembly',
    'fc_enclosure', 'fc_headless', 'fc_techdraw_export', 'fc_techdraw_dimension',
    'fc_cam',
];
const REMOVED = ['fc_export_dxf'];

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
const asyncQueue = [];
const ta = (name, fn) => asyncQueue.push([name, fn]);

const fakeCtx = { get: () => undefined };
const specs = createToolSpecs(fakeCtx, {});
const names = specs.map((s) => s.spec.name);
const byName = (name) => specs.find((s) => s.spec.name === name);

// v2.12.0：fc_deliver 编排测试用的假 RPC——按脚本里的标记回 FC_AUDIT_JSON / FC_MESHAUDIT_JSON / FC_EXPORT_JSON。
const meshPassRow = {
    doc: 'Doc', name: 'Part', verdict: 'PASS', facets: 12, points: 8, edges: 18, volume_mm3: 1000,
    area_mm2: 600, avg_wall_mm: 1, solid: true, non_manifold: 0, self_intersections: 0, invalid_points: 0,
    corrupted_facets: 0, invalid_neighbourhood: 0, non_uniform_oriented: 0, components: 1,
};
function makeDeliverRpc(log, overrides = {}) {
    return async (method, args, timeoutMs) => {
        const py = String(args?.[0] ?? '');
        log.push({ method, args, timeoutMs, py });
        if (py.includes('FC_MESHAUDIT_JSON')) {
            const rows = overrides.mesh ?? [meshPassRow];
            return { ok: true, result: { success: true, message: 'FC_MESHAUDIT_JSON' + JSON.stringify(rows) + '\n' } };
        }
        if (py.includes('FC_EXPORT_JSON')) {
            if (overrides.exportThrow)
                throw new Error('export exploded');
            const fmt = JSON.parse(/^fmt = (".*")$/m.exec(py)[1]);
            const out = JSON.parse(/^out = (".*")$/m.exec(py)[1]);
            const content = overrides.content?.[fmt] ?? ('fake-' + fmt + '-' + 'x'.repeat(fmt === 'step' ? 100 : 200));
            if (overrides.dirFormat === fmt)
                mkdirSync(out, { recursive: true });
            else
                writeFileSync(out, content);
            const bytes = Buffer.byteLength(content);
            const md5 = createHash('md5').update(content).digest('hex');
            const failed = overrides.failFormat === fmt || (overrides.verify && overrides.verify.ok === false);
            const verify = failed
                ? (overrides.failVerify ?? overrides.verify ?? { ok: false, reopened: true, bytes, solids: 0, error: '回读不完整' })
                : { ok: true, reopened: true, bytes, solids: 1, volume_mm3: 1000, bbox_mm: [10, 10, 10] };
            return { ok: true, result: { success: true, message: 'FC_EXPORT_JSON' + JSON.stringify({
                path: out, format: fmt, bytes, md5, doc: 'Doc', objects: ['Part'], verify,
            }) + '\n' } };
        }
        // v2.14.0：fc_deliver 可选工程图 → fc_techdraw_export 的假回执（FC_TECHDRAW_JSON / FC_TECHDRAW_ERR）。
        if (py.includes('FC_TECHDRAW_JSON')) {
            if (overrides.drawingThrow)
                throw new Error('techdraw exploded');
            const fmt = JSON.parse(/^fmt = (".*")$/m.exec(py)[1]);
            const out = JSON.parse(/^out = (".*")$/m.exec(py)[1]);
            const content = overrides.drawingContent ?? ('fake-drawing-' + fmt + '-' + 'y'.repeat(150));
            if (overrides.drawingDirFormat === fmt)
                mkdirSync(out, { recursive: true });
            else
                writeFileSync(out, content);
            const bytes = Buffer.byteLength(content);
            const md5 = createHash('md5').update(content).digest('hex');
            if (overrides.failDrawing === fmt)
                return { ok: true, result: { success: true, message: 'FC_TECHDRAW_ERR工程图导出失败: TechDrawGui unavailable\n' } };
            return { ok: true, result: { success: true, message: 'FC_TECHDRAW_JSON' + JSON.stringify({
                path: out, format: fmt, bytes, md5, doc: 'Doc', page: 'Page', views: ['front'], objects: ['Part'],
            }) + '\n' } };
        }
        if (py.includes('FC_AUDIT_JSON')) {
            if (overrides.auditThrow)
                throw new Error('audit exploded');
            const rows = overrides.audit ?? [{ doc: 'Doc', name: 'Part', valid: true, solids: 1, volume_mm3: 1000, faces: 6, bbox_mm: [10, 10, 10] }];
            return { ok: true, result: { success: true, message: 'FC_AUDIT_JSON' + JSON.stringify(rows) + '\n' } };
        }
        throw new Error('unexpected script');
    };
}

t('host: 工具面 40 个，名字与 manifest 完全一致', () => {
    assert.equal(specs.length, 40);
    assert.deepEqual([...names].sort(), [...EXPECTED].sort());
});
t('host: 工具名唯一、key 唯一', () => {
    assert.equal(new Set(names).size, names.length);
    assert.equal(new Set(specs.map((s) => s.key)).size, specs.length);
});
t('host: 每个工具都有完整契约字段', () => {
    for (const { key, spec } of specs) {
        assert.ok(typeof key === 'string' && key.length > 0, 'key');
        assert.ok(typeof spec.name === 'string' && spec.name.length > 0, key + ' name');
        assert.ok(typeof spec.description === 'string' && spec.description.length > 0, key + ' description');
        assert.ok(spec.parameters && typeof spec.parameters === 'object' && !Array.isArray(spec.parameters), key + ' parameters');
        assert.ok(spec.output && spec.output.schema, key + ' output.schema');
        assert.equal(typeof spec.output.render, 'function', key + ' output.render');
        assert.equal(typeof spec.execute, 'function', key + ' execute');
        assert.ok(Number.isFinite(spec.timeoutMs) && spec.timeoutMs > 0, key + ' timeoutMs');
        assert.equal(typeof spec.isConcurrencySafe, 'function', key + ' isConcurrencySafe');
        assert.equal(typeof spec.isConcurrencySafe(), 'boolean', key + ' isConcurrencySafe()');
    }
});
ta('host: v2.13.0 起全工具在注入假 RPC 下都返回显式 ok/code（code 在 CODES 码表里，ok 与码表一致）', async () => {
    const fakeRpc = async (method) => {
        if (method === 'ping') return { ok: true, result: 'pong' };
        if (method === 'get_rpc_status')
            return { ok: true, result: {
                addon_version: 't', protocol_version: '1',
                gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
                script_execution: { state: 'idle' }, async_jobs_running: [],
                access_policy: { mode: 'trusted' }, quiescent: true,
            } };
        if (method === 'get_parts_list' || method === 'list_documents' || method === 'get_objects')
            return { ok: true, result: [] };
        if (method === 'get_async_status') return { ok: true, result: { success: true, jobs: [] } };
        if (method === 'get_task_status') return { ok: true, result: { success: true, tasks: [] } };
        if (method === 'get_current_selection_anchor') return { ok: true, result: { success: false, error: 'no selection' } };
        if (method === 'get_active_screenshot') return { ok: true, result: '' };
        if (method === 'get_object')
            return { ok: true, result: { Name: 'X', Label: 'X', TypeId: 'Part::Feature', Properties: {}, Placement: null, Shape: null } };
        return { ok: true, result: { success: true, output: '' } };
    };
    const fake = createToolSpecs(fakeCtx, {
        rpcImpl: fakeRpc,
        headlessImpl: async () => ({ ok: true, result: { ok: true, result: {} }, meta: { ms: 1 } }),
    });
    assert.equal(fake.length, 40);
    // fc_deliver 的默认 out_dir 是当前目录：泛测必须给临时目录，否则失败 manifest 会落进仓库。
    const genericTmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-freecad-host-generic-'));
    try {
        for (const { key, spec } of fake) {
            const args = spec.name === 'fc_deliver' ? { out_dir: genericTmp, name: 'generic' } : {};
            const r = await spec.execute(args, {});
            assert.ok(r !== null && typeof r === 'object', key + ' 应返回回执对象');
            assert.equal(typeof r.ok, 'boolean', key + ' 应有显式 ok');
            assert.equal(typeof r.code, 'string', key + ' 应有显式 code');
            assert.ok(isKnownCode(r.code), key + ' code 不在 CODES: ' + r.code);
            assert.equal(CODES[r.code].ok, r.ok, key + ' code 与 ok 语义不一致: ' + r.code);
        }
    } finally {
        rmSync(genericTmp, { recursive: true, force: true });
    }
});
t('host: 已移除的 DXF 工具不在工具面（v2.10.0 恢复 TechDraw 尺寸标注 / 页面导出）', () => {
    for (const name of REMOVED)
        assert.equal(names.includes(name), false, name + ' 仍被注册');
    assert.ok(T.techdraw >= 1815000, 'T.techdraw=' + String(T.techdraw));
});
t('host: v2.11.0 工具描述瘦身——每个 description ≤ 250 字符（v2.10.0 常驻 14,340 字符）', () => {
    let total = 0;
    for (const { spec } of specs) {
        total += spec.description.length;
        assert.ok(spec.description.length <= 250, spec.name + ' description=' + spec.description.length + ' > 250');
    }
    assert.ok(total <= 40 * 250, 'total description chars=' + total);
    assert.ok(total < 8000, 'total description chars 应明显低于 v2.10.0 的 14,340，实际 ' + total);
});
t('host: VERSION 与 package.json 一致且为 3.1.0', () => {
    const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    assert.equal(VERSION, '3.1.0');
    assert.equal(pkg.version, VERSION);
});
t('host: 超时预算覆盖内部最坏值', () => {
    assert.equal(T.health, 60000, 'health=' + String(T.health));
    assert.ok(T.scene >= 85000, 'scene=' + T.scene);
    assert.ok(T.see >= 140000, 'see=' + T.see);
    assert.ok(T.do >= 1815000, 'do=' + T.do);
    assert.ok(T.export >= 1815000, 'export=' + T.export);
    assert.ok(T.fem >= 1815000, 'fem=' + T.fem);
    assert.ok(T.measure >= 1815000, 'measure=' + T.measure);
    assert.ok(T.assembly >= 1815000, 'assembly=' + T.assembly);
    assert.ok(T.model >= 1815000, 'model=' + T.model);
    assert.ok(T.headless >= 1815000, 'headless=' + T.headless);
    assert.ok(T.techdraw >= 1815000, 'techdraw=' + T.techdraw);
    assert.ok(T.reload >= 90000, 'reload=' + T.reload);
});

ta('host: fc_rt_do 空 code 被拦截（不发起 RPC）', async () => {
    const r = await byName('fc_rt_do').spec.execute({ code: '   ' });
    assert.ok(String(r.text).includes('code 为空'));
});
ta('host: fc_export 拒绝不支持的 format', async () => {
    const r = await byName('fc_export').spec.execute({ format: 'dxf' });
    assert.ok(String(r.text).includes('只支持 glb / step / stl / 3mf / iges / brep'));
});
ta('host: fc_sketch 拒绝未知 action', async () => {
    const r = await byName('fc_sketch').spec.execute({ action: 'frobnicate' });
    assert.ok(String(r.text).includes('不认识的 action'));
});
ta('host: fc_partdesign 缺 profile / length 的校验', async () => {
    const a = await byName('fc_partdesign').spec.execute({ action: 'add_feature', feature: 'pad' });
    assert.ok(String(a.text).includes('需要 profile'));
    const b = await byName('fc_partdesign').spec.execute({ action: 'add_feature', feature: 'pad', profile: 'Sk' });
    assert.ok(String(b.text).includes('需要 length'));
});
ta('host: fc_spreadsheet set 空 cells 被拦截', async () => {
    const r = await byName('fc_spreadsheet').spec.execute({ action: 'set' });
    assert.ok(String(r.text).includes('set 需要 cells'));
});
t('host: fc_launch 参数契约（launch 布尔 + wait；默认不 spawn）', () => {
    const spec = byName('fc_launch').spec;
    assert.equal(spec.parameters.launch.type, 'boolean');
    assert.equal(spec.parameters.wait.type, 'number');
    // 默认诊断：描述里必须写明 launch 缺省 = 只诊断、绝不 spawn。
    assert.ok(spec.description.includes('只诊断'), 'fc_launch 描述应说明默认只诊断');
});
t('host: fc_measure 参数契约（四种 action + a/b/objects/tolerance/timeout）', () => {
    const spec = byName('fc_measure').spec;
    assert.equal(spec.parameters.action.type, 'string');
    assert.equal(spec.parameters.a.type, 'string');
    assert.equal(spec.parameters.b.type, 'string');
    assert.equal(spec.parameters.objects.type, 'json');
    assert.equal(spec.parameters.tolerance.type, 'number');
    assert.equal(spec.parameters.timeout.type, 'number');
    assert.ok(spec.description.includes('distance') && spec.description.includes('angle') &&
        spec.description.includes('diameter') && spec.description.includes('interference'));
    assert.equal(spec.isConcurrencySafe(), true);
});
ta('host: fc_measure 非法 timeout 被拦截（不发起 RPC）', async () => {
    const r = await byName('fc_measure').spec.execute({ action: 'distance', a: 'A', b: 'B', timeout: 0 });
    assert.ok(String(r.text).includes('timeout'), String(r.text));
});
ta('host: fc_obj_get 成功路径（回归：MAX_EXEC_TEXT 漏导入曾使每次成功调用静默折成 TOOL_INTERNAL_ERROR）', async () => {
    const fakeRpc = async (method) => {
        if (method === 'get_object')
            return { ok: true, result: { Name: 'Box', Label: 'Box', TypeId: 'Part::Box', Properties: { Length: { Value: 10 } }, Placement: null, Shape: null } };
        return { ok: true, result: { success: true, output: '' } };
    };
    const fake = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const r = await fake.find((s) => s.spec.name === 'fc_obj_get').spec.execute({ doc_name: 'Doc', obj_name: 'Box' }, {});
    assert.equal(r.ok, true, '成功路径应 ok=true，实际 code=' + r.code + ' text=' + String(r.text));
    assert.equal(r.code, 'OK');
    assert.ok(String(r.text).includes('Box'), '回执应含对象名');
});
t('host: 写工具的 dry_run / 导出的 verify 参数契约', () => {
    for (const name of ['fc_sketch', 'fc_spreadsheet', 'fc_partdesign', 'fc_assembly', 'fc_enclosure'])
        assert.equal(byName(name).spec.parameters.dry_run.type, 'boolean', name + ' dry_run');
    assert.equal(byName('fc_export').spec.parameters.verify.type, 'boolean');
});
t('host: fc_assembly 参数契约（11 个 action + JCS / 驱动参数）', () => {
    const spec = byName('fc_assembly').spec;
    assert.equal(spec.parameters.action.type, 'string');
    for (const k of ['doc_name', 'assembly', 'joints', 'source', 'part', 'joint', 'type', 'part1', 'part2', 'ref1', 'ref2'])
        assert.equal(spec.parameters[k].type, 'string', k);
    for (const k of ['placement', 'point1', 'point2', 'axis1', 'axis2', 'x_axis1', 'x_axis2', 'moves'])
        assert.equal(spec.parameters[k].type, 'json', k);
    for (const k of ['link', 'suppressed', 'dry_run'])
        assert.equal(spec.parameters[k].type, 'boolean', k);
    assert.equal(spec.parameters.value.type, 'number');
    assert.equal(spec.parameters.timeout.type, 'number');
    assert.equal(spec.isConcurrencySafe(), false);
    for (const a of ['create', 'add_part', 'ground', 'add_joint', 'solve', 'status', 'drive', 'release', 'suppress', 'delete', 'explode', 'resume'])
        assert.ok(spec.description.includes(a), 'description 缺 action ' + a);
    assert.ok(spec.description.includes('ASSEMBLY') || spec.description.includes('solve 返回码'));
});
ta('host: fc_assembly 非法 action / 缺参数被拦截（不发起 RPC）', async () => {
    const spec = byName('fc_assembly').spec;
    const a = await spec.execute({ action: 'frobnicate' });
    assert.ok(String(a.text).includes('不认识的 action'));
    const b = await spec.execute({ action: 'add_joint', joint: 'J1', type: 'Revolute' });
    assert.ok(String(b.text).includes('需要 part1'), String(b.text));
    const c = await spec.execute({ action: 'drive', joint: 'J1' });
    assert.ok(String(c.text).includes('需要 value'), String(c.text));
    const d = await spec.execute({ action: 'ground' });
    assert.ok(String(d.text).includes('需要 part1'), String(d.text));
    const e = await spec.execute({ action: 'add_part' });
    assert.ok(String(e.text).includes('需要 source'), String(e.text));
    const f = await spec.execute({ action: 'add_joint', joint: 'J1', type: 'Revolute', part1: 'A', part2: 'B', point1: [1, 2] });
    assert.ok(String(f.text).includes('需要 [x, y, z]'), String(f.text));
    const g = await spec.execute({ action: 'add_joint', joint: 'J1', type: 'Gears', part1: 'A', part2: 'B' });
    assert.ok(String(g.text).includes('不支持的关节类型'), String(g.text));
});
t('host: fc_enclosure 参数契约（board / closure / snap / 造型 / ports / dry_run）', () => {
    const spec = byName('fc_enclosure').spec;
    assert.equal(spec.parameters.board.type, 'string');
    assert.equal(spec.parameters.closure.type, 'string');
    assert.equal(spec.parameters.ports.type, 'json');
    assert.equal(spec.parameters.timeout.type, 'number');
    for (const k of ['board_w', 'board_h', 'mount_pitch_x', 'mount_pitch_y', 'wall', 'cav_z', 'snap_gap', 'snap_hook', 'snap_lip', 'snap_lead_in',
        'corner_radius', 'seam_chamfer', 'port_clearance', 'port_fillet', 'port_chamfer', 'notch_width', 'notch_height'])
        assert.equal(spec.parameters[k].type, 'number', k);
    assert.equal(spec.parameters.snap_sides.type, 'string');
    assert.equal(spec.parameters.finger_notch.type, 'boolean');
    assert.equal(spec.parameters.dry_run.type, 'boolean');
    assert.equal(spec.isConcurrencySafe(), false);
    for (const kw of ['snap', 'press', 'fit', 'holes', 'ENCLOSURE_PASS', 'z 带避让', '造型', '独立开窗', '指槽'])
        assert.ok(spec.description.includes(kw), 'description 缺 ' + kw);
    assert.ok(Object.prototype.hasOwnProperty.call(BOARD_PRESETS, 'rpi4b'), 'BOARD_PRESETS 缺 rpi4b');
});
t('host: v2.7.0 timeout 契约 —— sketch / spreadsheet / partdesign / enclosure 均有 timeout，宿主预算覆盖最坏值', () => {
    for (const name of ['fc_sketch', 'fc_spreadsheet', 'fc_partdesign', 'fc_enclosure']) {
        const spec = byName(name).spec;
        assert.equal(spec.parameters.timeout.type, 'number', name + ' timeout');
        assert.ok(spec.timeoutMs >= 1815000, name + ' timeoutMs=' + String(spec.timeoutMs));
    }
    assert.ok(T.model >= 1815000, 'T.model=' + String(T.model));
});
t('host: BOARD_PRESETS rpi5（85×56 / 58×49 / Ø2.7）+ rpi4b 右手性修正', () => {
    const r5 = BOARD_PRESETS.rpi5;
    assert.ok(r5, 'BOARD_PRESETS 缺 rpi5');
    assert.equal(r5.board_w, 85);
    assert.equal(r5.board_h, 56);
    assert.equal(r5.mount_pitch_x, 58);
    assert.equal(r5.mount_pitch_y, 49);
    assert.equal(r5.mount_inset, 3.5);
    assert.equal(r5.mount_dia, 2.7);
    assert.equal(r5.cav_z, 27.0);
    assert.deepEqual(r5.ports.front.map((p) => p[0]), ['usbc', 'hdmi', 'hdmi']);
    assert.deepEqual(r5.ports.front.map((p) => p[1]), [11.2, 25.8, 39.2]);
    assert.deepEqual(r5.ports.right.map((p) => p[0]), ['eth', 'usb_stack', 'usb_stack']);
    assert.deepEqual(r5.ports.right.map((p) => p[1]), [10.2, 29.05, 47.0]);
    assert.equal(r5.ports.left, undefined, 'Pi 5 的 USB/ETH 在 right 边');
    // rpi4b：USB/网口在 right（旧版错写 left，官方 DXF 实测确认）
    assert.deepEqual(BOARD_PRESETS.rpi4b.ports.right.map((p) => p[0]), ['eth', 'usb_stack', 'usb_stack']);
    assert.equal(BOARD_PRESETS.rpi4b.ports.left, undefined, 'rpi4b 的 USB/ETH 应在 right 边');
    assert.equal(BOARD_PRESETS.rpi4b.cav_z, 27.0);
});
t('host: BOARD_PRESETS zero2w（65×30 / 58×23 / Ø2.7 / 板厚 1.6 / 三接口同 front 边）', () => {
    const z = BOARD_PRESETS.zero2w;
    assert.ok(z, 'BOARD_PRESETS 缺 zero2w');
    assert.equal(z.board_w, 65);
    assert.equal(z.board_h, 30);
    assert.equal(z.board_t, 1.6);
    assert.equal(z.mount_pitch_x, 58);
    assert.equal(z.mount_pitch_y, 23);
    assert.equal(z.mount_inset, 3.5);
    assert.equal(z.mount_dia, 2.7);
    assert.equal(z.cav_z, 16.0);
    assert.deepEqual(z.ports.front.map((p) => p[0]), ['mini_hdmi', 'micro_usb', 'micro_usb']);
    assert.deepEqual(z.ports.front.map((p) => p[1]), [12.4, 41.4, 54.0]);
    assert.equal(z.ports.right, undefined, 'zero2w 没有 right 边接口');
});
ta('host: fc_enclosure 非法 closure / 未知预设 / 缺板参被拦截（不发起 RPC）', async () => {
    const spec = byName('fc_enclosure').spec;
    const a = await spec.execute({ closure: 'weld' });
    assert.ok(String(a.text).includes('不认识的 closure'), String(a.text));
    const b = await spec.execute({ board: 'banana' });
    assert.ok(String(b.text).includes('不认识的 board 预设'), String(b.text));
    const c = await spec.execute({ board_w: 85 });
    assert.ok(String(c.text).includes('需要 board 预设名'), String(c.text));
});
ta('host: v2.7.0 fc_sketch / fc_spreadsheet / fc_partdesign 非法 timeout → INVALID_ARGS（不发起 RPC）', async () => {
    for (const name of ['fc_sketch', 'fc_spreadsheet', 'fc_partdesign']) {
        const r = await byName(name).spec.execute({ action: 'status', timeout: 0 });
        assert.equal(r.ok, false, name + ' ok');
        assert.equal(r.code, 'INVALID_ARGS', name + ' code=' + String(r.code));
        assert.ok(String(r.text).includes('timeout'), name + ' text=' + String(r.text).slice(0, 120));
    }
});
ta('host: v2.7.0 fc_enclosure 非法数值 / ports / snap 参数 → INVALID_ARGS（不发起 RPC）', async () => {
    const spec = byName('fc_enclosure').spec;
    const cases = [
        [{ board: 'rpi4b', wall: 0 }, 'wall'],
        [{ board: 'rpi4b', board_w: NaN }, 'board_w'],
        [{ board: 'rpi4b', ports: [] }, 'ports 必须是对象'],
        [{ board: 'rpi4b', ports: { front: [['usbc', 2]] } }, '接口开窗越界'],
        [{ board: 'rpi4b', ports: { front: [['usbc', 10], ['hdmi', 13]] } }, '接口开窗重叠'],
        [{ board: 'rpi4b', snap_sides: 'left,diagonal' }, '不认识的卡扣边'],
        [{ board: 'rpi4b', cav_z: 12 }, 'snap_sides 与接口带冲突'],
    ];
    for (const [args, needle] of cases) {
        const r = await spec.execute(args);
        assert.equal(r.ok, false, JSON.stringify(args) + ' ok');
        assert.equal(r.code, 'INVALID_ARGS', JSON.stringify(args) + ' code=' + String(r.code));
        assert.ok(String(r.text).includes(needle), JSON.stringify(args) + ' → ' + String(r.text).slice(0, 160));
    }
});
ta('host: v2.7.0 timeout 透传 + still_running 保留 task_id（注入 rpc，不依赖 FreeCAD）', async () => {
    const calls = [];
    const fakeRpc = async (method, args, timeoutMs) => {
        calls.push({ method, args, timeoutMs });
        return {
            ok: true,
            result: { success: false, mutation_outcome: 'still_running', task_id: 'fc:77', error: 'GUI dispatch timed out' },
        };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const fakeSpec = (name) => fakeSpecs.find((s) => s.spec.name === name).spec;
    const cases = [
        ['fc_sketch', { action: 'status', timeout: 600 }],
        ['fc_spreadsheet', { action: 'status', timeout: 600 }],
        ['fc_partdesign', { action: 'status', timeout: 600 }],
        ['fc_enclosure', { board: 'rpi4b', timeout: 600 }],
    ];
    for (const [name, args] of cases) {
        calls.length = 0;
        const r = await fakeSpec(name).execute(args, {});
        assert.equal(r.ok, false, name + ' ok');
        assert.equal(r.code, 'TIMEOUT_STILL_RUNNING', name + ' code=' + String(r.code));
        assert.equal(r.task_id, 'fc:77', name + ' task_id=' + String(r.task_id));
        assert.ok(String(r.text).includes('fc_task_status'), name + ' text=' + String(r.text).slice(0, 160));
        assert.equal(calls.length, 1, name + ' calls=' + String(calls.length));
        assert.equal(calls[0].method, 'execute_code', name + ' method');
        assert.equal(calls[0].args[1], 600, name + ' addon timeout=' + String(calls[0].args[1]));
        assert.equal(calls[0].args[2], false, name + ' rollback');
        assert.equal(calls[0].timeoutMs, 615000, name + ' rpcMs=' + String(calls[0].timeoutMs));
    }
    calls.length = 0;
    const def = await fakeSpec('fc_sketch').execute({ action: 'status' }, {});
    assert.equal(def.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(calls[0].args[1], 300, 'default timeout=' + String(calls[0].args[1]));
    assert.equal(calls[0].timeoutMs, 315000, 'default rpcMs=' + String(calls[0].timeoutMs));
});
t('host: v2.8.0 fc_partdesign pattern_kind 契约（linear / polar + PolarPattern 描述）', () => {
    const spec = byName('fc_partdesign').spec;
    assert.equal(spec.parameters.pattern_kind.type, 'string');
    for (const kw of ['pattern_kind', 'polar', 'PolarPattern', '(0, 360]'])
        assert.ok(spec.description.includes(kw), 'description 缺 ' + kw);
    // v2.11.0 描述瘦身：默认轴 Z_Axis 这类长坑细节由 references/partdesign.md 承接。
    const ref = readFileSync(path.join(here, '..', 'skills', 'freecad-modeling', 'references', 'partdesign.md'), 'utf8');
    assert.ok(ref.includes('Z_Axis'), 'references/partdesign.md 应说明默认轴 Z_Axis');
    assert.ok(String(spec.parameters.angle.description).includes('(0, 360]'), 'angle 描述');
    assert.ok(String(spec.parameters.spacing.description).includes('polar'), 'spacing 描述');
});
ta('host: v2.8.0 fc_partdesign polar 校验（注入 rpc，不依赖 FreeCAD）', async () => {
    const calls = [];
    const fakeRpc = async (method, args, timeoutMs) => {
        calls.push({ method, args, timeoutMs });
        return { ok: true, result: { success: true, output: '' } };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const pd = fakeSpecs.find((s) => s.spec.name === 'fc_partdesign').spec;
    // 非法 pattern_kind → 拦截，不发 rpc
    calls.length = 0;
    const a = await pd.execute({ action: 'add_feature', feature: 'pattern', pattern_kind: 'spiral', originals: ['P'] }, {});
    assert.ok(String(a.text).includes('只支持 linear / polar'), String(a.text));
    assert.equal(calls.length, 0);
    // linear 缺 spacing → 拦截
    calls.length = 0;
    const b = await pd.execute({ action: 'add_feature', feature: 'pattern', originals: ['P'] }, {});
    assert.ok(String(b.text).includes('linear pattern 需要 spacing'), String(b.text));
    assert.equal(calls.length, 0);
    // polar angle 越界（400 / 0）→ 拦截
    calls.length = 0;
    const c = await pd.execute({ action: 'add_feature', feature: 'pattern', pattern_kind: 'polar', originals: ['P'], angle: 400 }, {});
    assert.ok(String(c.text).includes('(0, 360]'), String(c.text));
    const d = await pd.execute({ action: 'add_feature', feature: 'pattern', pattern_kind: 'polar', originals: ['P'], angle: 0 }, {});
    assert.ok(String(d.text).includes('(0, 360]'), String(d.text));
    assert.equal(calls.length, 0);
    // polar 合法（不需要 spacing）→ 发 rpc，脚本含 PolarPattern 分支
    calls.length = 0;
    await pd.execute({ action: 'add_feature', feature: 'pattern', pattern_kind: 'polar', originals: ['Pocket'], angle: 360, occurrences: 4 }, {});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'execute_code');
    const script = String(calls[0].args[0]);
    assert.ok(script.includes('pattern_kind = "polar"'), 'script pattern_kind');
    assert.ok(script.includes('PartDesign::PolarPattern'), 'script PolarPattern');
    assert.ok(script.includes('f.Angle = ang'), 'script Angle');
});
ta('host: v2.8.0 fc_export 接受 iges / brep（注入 rpc，不依赖 FreeCAD）', async () => {
    const calls = [];
    const fakeRpc = async (method, args, timeoutMs) => {
        calls.push({ method, args, timeoutMs });
        return { ok: true, result: { success: true, output: '' } };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const ex = fakeSpecs.find((s) => s.spec.name === 'fc_export').spec;
    for (const [fmt, ext] of [['iges', '.iges'], ['brep', '.brep']]) {
        calls.length = 0;
        const r = await ex.execute({ format: fmt, path: '/tmp/probe' + ext }, {});
        assert.equal(calls.length, 1, fmt + ' calls');
        const script = String(calls[0].args[0]);
        assert.ok(script.includes('fmt in ("step", "iges", "brep")'), fmt + ' script 分支');
        assert.ok(script.includes('Part.export(objs, out)'), fmt + ' Part.export');
        assert.ok(r.text !== undefined, fmt + ' 回执');
    }
    // path 后缀不一致仍拦截：format=iges 却给 .brep
    calls.length = 0;
    const bad = await ex.execute({ format: 'iges', path: '/tmp/probe.brep' }, {});
    assert.ok(String(bad.text).includes('后缀与 format'), String(bad.text));
    assert.equal(calls.length, 0);
});
t('host: v2.9.0 fc_headless 参数契约（code/script 互斥 + doc + timeout；独立进程可并行）', () => {
    const spec = byName('fc_headless').spec;
    assert.equal(spec.parameters.code.type, 'string');
    assert.equal(spec.parameters.script.type, 'string');
    assert.equal(spec.parameters.doc.type, 'string');
    assert.equal(spec.parameters.timeout.type, 'number');
    assert.equal(spec.isConcurrencySafe(), true, '无头是独立进程，应可并行');
    assert.ok(spec.timeoutMs >= 1815000, 'timeoutMs=' + String(spec.timeoutMs));
    for (const kw of ['freecadcmd', '无 GUI', '批处理', 'CI', 'fc_hl_emit', 'access_policy', 'exit code 仍是 0'])
        assert.ok(spec.description.includes(kw), 'description 缺 ' + kw);
});
ta('host: v2.9.0 fc_headless 参数校验 → INVALID_ARGS（注入 headlessImpl，不依赖 freecadcmd）', async () => {
    const calls = [];
    const fakeHl = async (o) => {
        calls.push(o);
        return { ok: true, result: { ok: true, result: { n: 1 } }, meta: { ms: 5, exitCode: 0 } };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { headlessImpl: fakeHl });
    const hl = fakeSpecs.find((s) => s.spec.name === 'fc_headless').spec;
    const a = await hl.execute({});
    assert.equal(a.ok, false, '空参数');
    assert.equal(a.code, 'INVALID_ARGS');
    const b = await hl.execute({ code: 'x', script: 'y.py' });
    assert.equal(b.code, 'INVALID_ARGS', 'code+script 互斥');
    assert.ok(String(b.text).includes('互斥'), String(b.text));
    const c = await hl.execute({ code: 'x', doc: path.join(here, 'no-such-file.FCStd') });
    assert.equal(c.code, 'INVALID_ARGS', 'doc 不存在');
    const d = await hl.execute({ code: 'x', doc: path.join(here, '..', 'package.json') });
    assert.equal(d.code, 'INVALID_ARGS', 'doc 后缀不是 .FCStd');
    assert.equal(calls.length, 0, '非法参数不应触发无头运行');
    // 合法路径 → 透传 userSource / timeoutMs / doc
    const e = await hl.execute({ code: 'fc_hl_emit({"ok": true})', timeout: 600 });
    assert.equal(e.ok, true);
    assert.equal(e.code, 'OK');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].timeoutMs, 600000);
    assert.equal(calls[0].userSource, 'fc_hl_emit({"ok": true})');
});
ta('host: v2.9.0 fc_headless 回执折算（SCRIPT_FAILED / HEADLESS_TIMEOUT / stdout 尾部 / 修法）', async () => {
    const mk = (impl) => createToolSpecs(fakeCtx, { headlessImpl: impl }).find((s) => s.spec.name === 'fc_headless').spec;
    // 传输成功但脚本失败 → SCRIPT_FAILED（error 在 result 里）
    const r1 = await mk(async () => ({ ok: true, result: { ok: false, error: 'ValueError: boom' }, meta: { ms: 9 } })).execute({ code: 'x' });
    assert.equal(r1.ok, false);
    assert.equal(r1.code, 'SCRIPT_FAILED');
    assert.ok(String(r1.text).includes('ValueError: boom'), String(r1.text));
    // 传输失败 → HEADLESS_<KIND> + 修法 + 尾部
    const r2 = await mk(async () => ({ ok: false, kind: 'timeout', error: '无头进程超时', hint: '检查死循环', meta: { stdoutTail: 'tail-out', stderrTail: 'tail-err' } })).execute({ code: 'x' });
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'HEADLESS_TIMEOUT');
    assert.ok(String(r2.text).includes('检查死循环'), String(r2.text));
    assert.ok(String(r2.text).includes('tail-out'), String(r2.text));
    // channel 不可用 → HEADLESS_CHANNEL + freecadCmdExe 修法
    const r3 = await mk(async () => ({ ok: false, kind: 'channel', error: '未找到 freecadcmd.exe', hint: '设 config.freecadCmdExe' })).execute({ code: 'x' });
    assert.equal(r3.code, 'HEADLESS_CHANNEL');
    assert.ok(String(r3.text).includes('freecadCmdExe'), String(r3.text));
});
t('host: v2.9.0 fc_health 描述含 headless 能力行', () => {
    assert.ok(byName('fc_health').spec.description.includes('headless'), 'fc_health 描述应列 headless');
});
t('host: v2.11.0 fc_health 降本——T.health 60s；FEM 探测 TTL 缓存命中不重复 execute_code；GUI 忙跳过探测', async () => {
    const status = {
        addon_version: 't', protocol_version: '1',
        gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
        script_execution: { state: 'idle' },
        async_jobs_running: [],
        access_policy: { mode: 'trusted' },
        quiescent: true,
    };
    let now = 1000;
    const calls = [];
    const mkRpc = (st) => async (method, args, timeoutMs) => {
        calls.push({ method, timeoutMs });
        if (method === 'ping') return { ok: true, result: 'pong' };
        if (method === 'get_rpc_status') return { ok: true, result: st };
        if (method === 'get_parts_list') return { ok: true, result: [] };
        if (method === 'execute_code')
            return { ok: true, result: { success: true, output: 'FC_FEM_PROBE{"ccx":"ccx.exe","gmsh":"gmsh.exe"}' } };
        return { ok: false, kind: 'internal', error: 'unexpected ' + method };
    };
    const mkHealth = (st) => createToolSpecs(fakeCtx, { rpcImpl: mkRpc(st), femProbeNow: () => now }).find((s) => s.spec.name === 'fc_health').spec;
    const health = mkHealth(status);
    const r1 = await health.execute({}, {});
    assert.equal(r1.ok, true);
    assert.equal(r1.code, 'OK');
    assert.equal(calls.filter((c) => c.method === 'execute_code').length, 1, '首次应探测 FEM 工具链');
    assert.ok(String(r1.text).includes('FEM 工具链: ccx=ccx.exe · gmsh=gmsh.exe'));
    assert.equal(r1.capabilities.fem.state, 'ok');
    await health.execute({}, {});
    assert.equal(calls.filter((c) => c.method === 'execute_code').length, 1, 'TTL 内命中缓存，不应再调 execute_code');
    // GUI 忙：fresh 实例、quiescent=false → 不调 execute_code，能力矩阵 fem 保持 unknown，文本写明跳过
    calls.length = 0;
    const busyStatus = { ...status, quiescent: false, gui_dispatch: { state: 'busy', ready: false, queued_tasks: 1 } };
    const rb = await mkHealth(busyStatus).execute({}, {});
    assert.equal(rb.ok, true);
    assert.equal(calls.filter((c) => c.method === 'execute_code').length, 0, 'GUI 忙时不应 execute_code 探测');
    assert.ok(String(rb.text).includes('FEM 工具链: 跳过探测'), String(rb.text).slice(0, 400));
    assert.equal(rb.capabilities.fem.state, 'unknown');
});

t('host: v2.10.0 fc_techdraw_export 参数契约（pdf/svg + page + timeout；GUI-only 写）', () => {
    const spec = byName('fc_techdraw_export').spec;
    for (const k of ['doc_name', 'objects', 'views', 'title', 'template', 'format', 'path', 'page'])
        assert.equal(spec.parameters[k].type, 'string', k);
    assert.equal(spec.parameters.scale.type, 'number');
    assert.equal(spec.parameters.timeout.type, 'number');
    assert.equal(spec.isConcurrencySafe(), false);
    assert.ok(spec.timeoutMs >= 1815000, 'timeoutMs=' + String(spec.timeoutMs));
    for (const kw of ['TechDraw', 'PDF/SVG', '已有页面', 'Page/Template/View', 'fc_audit'])
        assert.ok(spec.description.includes(kw), 'description 缺 ' + kw);
});
t('host: v2.10.0 fc_techdraw_dimension 参数契约（7 种 type + refs + timeout）', () => {
    const spec = byName('fc_techdraw_dimension').spec;
    for (const k of ['doc_name', 'page', 'view', 'type', 'refs', 'format', 'measure_type', 'label'])
        assert.equal(spec.parameters[k].type, 'string', k);
    assert.equal(spec.parameters.x.type, 'number');
    assert.equal(spec.parameters.y.type, 'number');
    assert.equal(spec.parameters.timeout.type, 'number');
    assert.equal(spec.isConcurrencySafe(), false);
    assert.ok(spec.timeoutMs >= 1815000, 'timeoutMs=' + String(spec.timeoutMs));
    for (const kw of ['Distance', 'DistanceX', 'DistanceY', 'Radius', 'Diameter', 'Angle', 'Angle3Pt', 'refs', 'page', 'view'])
        assert.ok(spec.description.includes(kw), 'description 缺 ' + kw);
});
ta('host: v2.10.0 TechDraw 非法 format / path 后缀 / timeout / type / refs → 拦截（不发起 RPC）', async () => {
    const ex = byName('fc_techdraw_export').spec;
    const dm = byName('fc_techdraw_dimension').spec;
    const a = await ex.execute({ format: 'dxf' });
    assert.ok(String(a.text).includes('只支持 pdf / svg'), String(a.text));
    const b = await ex.execute({ format: 'pdf', path: '/tmp/x.svg' });
    assert.ok(String(b.text).includes('后缀与 format'), String(b.text));
    const c = await ex.execute({ format: 'pdf', timeout: 0 });
    assert.equal(c.code, 'INVALID_ARGS', 'timeout=0 → ' + String(c.code));
    const d = await dm.execute({ type: 'Frobnicate', refs: 'Edge0' });
    assert.ok(String(d.text).includes('type 不支持'), String(d.text));
    const e = await dm.execute({ type: 'DistanceX' });
    assert.ok(String(e.text).includes('refs 必填'), String(e.text));
    const f = await dm.execute({ type: 'DistanceX', refs: 'Vertex0,Vertex2', timeout: 0 });
    assert.equal(f.code, 'INVALID_ARGS', 'dim timeout=0 → ' + String(f.code));
});
ta('host: v2.10.0 TechDraw timeout 透传 + still_running 保留 task_id（注入 rpc）', async () => {
    const calls = [];
    const fakeRpc = async (method, args, timeoutMs) => {
        calls.push({ method, args, timeoutMs });
        return {
            ok: true,
            result: { success: false, mutation_outcome: 'still_running', task_id: 'fc:88', error: 'GUI dispatch timed out' },
        };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const spec = (name) => fakeSpecs.find((s) => s.spec.name === name).spec;
    calls.length = 0;
    const r = await spec('fc_techdraw_export').execute({ doc_name: 'd', views: 'front,top', timeout: 600 }, {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(r.task_id, 'fc:88');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'execute_code');
    assert.equal(calls[0].args[1], 600, 'addon timeout=' + String(calls[0].args[1]));
    assert.equal(calls[0].args[2], false);
    assert.equal(calls[0].timeoutMs, 615000, 'rpcMs=' + String(calls[0].timeoutMs));
    calls.length = 0;
    const d = await spec('fc_techdraw_dimension').execute({ type: 'DistanceX', refs: 'Vertex0,Vertex2' }, {});
    assert.equal(d.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(calls[0].args[1], 300, 'default timeout=' + String(calls[0].args[1]));
    assert.equal(calls[0].timeoutMs, 315000, 'default rpcMs=' + String(calls[0].timeoutMs));
});
ta('host: v2.10.0 TechDraw 成功回执解析（FC_TECHDRAW_JSON / FC_DIM_JSON，注入 rpc）', async () => {
    const fakeRpc = async (method, args) => {
        const script = String(args[0]);
        if (script.includes('FC_TECHDRAW_JSON'))
            return { ok: true, result: { success: true, output: 'FC_TECHDRAW_JSON' + JSON.stringify({
                path: '/tmp/x.pdf', format: 'pdf', bytes: 1234, md5: 'abc', doc: 'd', page: 'Page_1', views: ['View_front_1'], objects: ['Box'],
            }) } };
        return { ok: true, result: { success: true, output: 'FC_DIM_JSON' + JSON.stringify({
            name: 'E2EDimX', type: 'DistanceX', value: 20, text: '20.00 mm', page: 'Page_1', view: 'View_front_1', x: 10, y: 20,
        }) } };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const spec = (name) => fakeSpecs.find((s) => s.spec.name === name).spec;
    const ex = await spec('fc_techdraw_export').execute({ doc_name: 'd' }, {});
    assert.ok(String(ex.text).includes('工程图导出完成 [pdf]'), String(ex.text));
    assert.ok(String(ex.text).includes('/tmp/x.pdf'));
    assert.ok(String(ex.text).includes('views: ["View_front_1"]'));
    const dm = await spec('fc_techdraw_dimension').execute({ type: 'DistanceX', refs: 'Vertex0,Vertex2' }, {});
    assert.ok(String(dm.text).includes('尺寸标注已添加 [DistanceX] E2EDimX'), String(dm.text));
    assert.ok(String(dm.text).includes('value: 20 mm · text: 20.00 mm'));
    assert.ok(String(dm.text).includes('fc_techdraw_export(page="Page_1")'));
});

ta('host: v2.12.0 fc_partdesign template 参数校验 → INVALID_ARGS（不发起 RPC）', async () => {
    let calls = 0;
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: async () => { calls += 1; throw new Error('不应发起 RPC'); } });
    const pd = fakeSpecs.find((s) => s.spec.name === 'fc_partdesign').spec;
    const cases = [
        [{ action: 'template' }, 'template'],
        [{ action: 'template', template: 'gearbox' }, 'template'],
        [{ action: 'template', template: 'flange', outer_dia: 80, inner_dia: 80 }, 'inner_dia'],
        [{ action: 'template', template: 'flange', bolt_count: 4 }, 'bolt_circle_dia'],
        [{ action: 'template', template: 'flange', bolt_count: 4, bolt_circle_dia: 78, bolt_dia: 6 }, '超出外圆'],
        [{ action: 'template', template: 'flange', bolt_count: 65 }, 'bolt_count'],
        [{ action: 'template', template: 'bracket', height: 6, thickness: 6 }, 'height'],
        [{ action: 'template', template: 'bracket', hole_dia: 40 }, 'hole_dia'],
        [{ action: 'template', template: 'bracket', hole_count: 9 }, 'hole_count'],
        [{ action: 'template', template: 'flange', thickness: 'abc' }, '数字'],
    ];
    for (const [args, needle] of cases) {
        const r = await pd.execute(args);
        assert.equal(r.ok, false, JSON.stringify(args));
        assert.equal(r.code, 'INVALID_ARGS', JSON.stringify(args) + ' → ' + String(r.code));
        assert.ok(String(r.text).includes(needle), JSON.stringify(args) + ' text=' + String(r.text));
    }
    assert.equal(calls, 0, '非法参数不应发起 RPC');
});
ta('host: v2.12.0 fc_partdesign template 合法 → 脚本含模板 / 参数，回执 OK', async () => {
    const calls = [];
    const fakeRpc = async (method, args) => {
        calls.push({ method, args });
        const info = {
            body: 'Flange', valid: true, solids: 1, volume: 41186.28, area: 7000, bbox: [80, 80, 10],
            faces: 20, tip: 'FlangeBoltPattern', group: ['FlangeDisk', 'FlangeBore', 'FlangeBoltHole', 'FlangeBoltPattern'],
            template: 'flange', params: { outer_dia: 80, inner_dia: 20, thickness: 10, bolt_count: 4, bolt_circle_dia: 60, bolt_dia: 6 },
            created: true,
        };
        return { ok: true, result: { success: true, message: 'FC_PARTDESIGN_JSON' + JSON.stringify(info) + '\n' } };
    };
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: fakeRpc });
    const pd = fakeSpecs.find((s) => s.spec.name === 'fc_partdesign').spec;
    const r = await pd.execute({ action: 'template', template: 'flange', inner_dia: 20, bolt_count: 4, bolt_circle_dia: 60, bolt_dia: 6 });
    assert.equal(r.ok, true, String(r.text));
    assert.equal(r.code, 'OK');
    assert.ok(String(r.text).includes('template flange'), String(r.text));
    assert.ok(String(r.text).includes('"outer_dia":80'), String(r.text));
    assert.equal(calls.length, 1);
    const py = String(calls[0].args[0]);
    assert.equal(calls[0].method, 'execute_code');
    assert.ok(py.includes('action = "template"'));
    assert.ok(py.includes('template = "flange"'));
    assert.ok(py.includes('def _pd_tpl_flange(doc):'));
    assert.ok(py.includes('\\"bolt_count\\":4'));
    assert.ok(py.includes('PartDesign::PolarPattern'));
});

ta('host: v2.12.0 fc_deliver 成功编排 → audit + 逐对象 mesh + step/stl + manifest（注入 rpc）', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', objects: 'Part, Part2', out_dir: tmp, name: 'bundle' });
        assert.equal(r.ok, true, String(r.text));
        assert.equal(r.code, 'DELIVER_PASS');
        assert.equal(r.manifest, path.join(tmp, 'bundle.manifest.json'));
        assert.ok(existsSync(r.manifest));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.schema, 'dsh-freecad-plugin/deliver-manifest@2');
        assert.equal(m.tool, 'fc_deliver');
        assert.equal(m.version, VERSION);
        assert.equal(m.freecad_version, null);
        assert.equal(m.status, 'delivered');
        assert.equal(m.doc, 'Doc');
        assert.deepEqual(m.objects, ['Part', 'Part2']);
        assert.deepEqual(m.requested_formats, ['step', 'stl']);
        assert.deepEqual(m.params, { linear_deflection: 0.1, angular_deflection: 0.5 });
        assert.equal(m.audit.code, 'AUDIT_PASS');
        assert.equal(m.audit.ok, true);
        assert.equal(m.mesh.length, 2);
        assert.deepEqual(m.mesh.map((x) => x.object), ['Part', 'Part2']);
        assert.ok(m.mesh.every((x) => x.ok === true && x.code === 'MESH_PASS'));
        assert.deepEqual(m.exports.map((x) => x.format), ['step', 'stl']);
        for (const ex of m.exports) {
            assert.equal(ex.ok, true);
            assert.equal(ex.code, 'OK');
            assert.ok(ex.verify && ex.verify.ok === true);
            assert.ok(ex.bytes > 0);
            assert.match(ex.md5, /^[a-f0-9]{32}$/);
            assert.match(ex.sha256, /^[a-f0-9]{64}$/);
            assert.equal(ex.sha256, sha256File(ex.path));
            assert.ok(ex.path.endsWith(ex.format === 'step' ? '.step' : '.stl'), ex.path);
        }
        assert.ok(m.completed_at);
        assert.equal(m.failure, undefined);
        assert.equal(log.length, 5, '1 audit + 2 mesh + 2 export');
        const auditCall = log.find((c) => c.py.includes('FC_AUDIT_JSON'));
        assert.ok(auditCall.py.includes('docname = "Doc"'));
        const meshCalls = log.filter((c) => c.py.includes('FC_MESHAUDIT_JSON'));
        assert.ok(meshCalls.some((c) => c.py.includes('obj_name = "Part"')));
        assert.ok(meshCalls.some((c) => c.py.includes('obj_name = "Part2"')));
        const exportCalls = log.filter((c) => c.py.includes('FC_EXPORT_JSON'));
        assert.ok(exportCalls.every((c) => c.args[1] === 300));
        assert.ok(exportCalls.some((c) => c.py.includes('fmt = "step"') && c.py.includes('bundle.step')));
        assert.ok(exportCalls.some((c) => c.py.includes('fmt = "stl"') && c.py.includes('bundle.stl')));
        assert.ok(String(r.text).includes('交付包完成'), String(r.text));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.12.0 fc_deliver formats=stl + 精度 / timeout 透传', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({
            doc_name: 'Doc', out_dir: tmp, name: 'stlonly', formats: 'STL',
            linear_deflection: 0.05, angular_deflection: 0.3, timeout: 600,
        });
        assert.equal(r.ok, true, String(r.text));
        assert.equal(r.code, 'DELIVER_PASS');
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.deepEqual(m.exports.map((x) => x.format), ['stl']);
        assert.deepEqual(m.requested_formats, ['stl']);
        assert.deepEqual(m.params, { linear_deflection: 0.05, angular_deflection: 0.3 });
        assert.equal(log.length, 3, '1 audit + 1 全文档 mesh + 1 export');
        const exportCall = log.find((c) => c.py.includes('FC_EXPORT_JSON'));
        assert.equal(exportCall.args[1], 600);
        assert.ok(exportCall.py.includes('fmt = "stl"'));
        assert.ok(exportCall.py.includes('ld = 0.05'));
        assert.ok(exportCall.py.includes('ad = 0.3'));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.12.0 fc_deliver audit 失败 → 短路，不 mesh / 不导出，manifest failed', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const badAudit = [{ doc: 'Doc', name: 'Part', valid: false, solids: 0, faces: 0, bbox_mm: [0, 0, 0] }];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { audit: badAudit }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'auditfail' });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'DELIVER_AUDIT_FAILED');
        assert.equal(log.length, 1, '只应跑 audit');
        assert.ok(existsSync(r.manifest));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.failure.code, 'DELIVER_AUDIT_FAILED');
        assert.equal(m.failure.details.step, 'audit');
        assert.equal(m.audit.code, 'AUDIT_FAIL');
        assert.equal(m.mesh.length, 0);
        assert.equal(m.exports.length, 0);
        assert.equal(existsSync(path.join(tmp, 'auditfail.step')), false);
        assert.equal(existsSync(path.join(tmp, 'auditfail.stl')), false);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.12.0 fc_deliver mesh 失败 → 短路，不导出，manifest failed', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const badMesh = [{ ...meshPassRow, verdict: 'FAIL', solid: false, non_manifold: 2 }];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { mesh: badMesh }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'meshfail' });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'DELIVER_MESH_FAILED');
        assert.equal(log.length, 2, 'audit + mesh');
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.failure.code, 'DELIVER_MESH_FAILED');
        assert.equal(m.failure.details.step, 'mesh');
        assert.equal(m.audit.code, 'AUDIT_PASS');
        assert.equal(m.mesh.length, 1);
        assert.equal(m.mesh[0].ok, false);
        assert.equal(m.mesh[0].code, 'MESH_FAIL');
        assert.equal(m.exports.length, 0);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.12.0 fc_deliver 导出回读校验失败 → 短路，manifest 记录失败导出', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, {
            rpcImpl: makeDeliverRpc(log, { verify: { ok: false, reopened: true, bytes: 10, solids: 0, error: '回读不完整' } }),
        });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'exportfail', formats: 'step' });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'DELIVER_EXPORT_FAILED');
        assert.equal(log.length, 3, 'audit + mesh + step 导出');
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.failure.code, 'DELIVER_EXPORT_FAILED');
        assert.equal(m.failure.details.step, 'export');
        assert.equal(m.exports.length, 1);
        assert.equal(m.exports[0].format, 'step');
        assert.equal(m.exports[0].ok, false);
        assert.equal(m.exports[0].code, 'EXPORT_VERIFY_FAILED');
        assert.equal(m.exports[0].verify.ok, false);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.12.0 fc_deliver 依赖工具抛异常 → manifest 仍落盘并标 failed', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { auditThrow: true }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'throwfail' });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'DELIVER_AUDIT_FAILED');
        assert.ok(existsSync(r.manifest));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.failure.details.code, 'TOOL_INTERNAL_ERROR');
        assert.ok(m.failure.text.includes('audit exploded'));
        assert.equal(m.exports.length, 0);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.12.0 fc_deliver 非法参数 → INVALID_ARGS（不发起 RPC）', async () => {
    let calls = 0;
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: async () => { calls += 1; throw new Error('不应发起 RPC'); } });
    const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
    const cases = [
        [{ formats: 'glb' }, 'formats'],
        [{ formats: 'step,stp' }, 'formats'],
        [{ name: '../evil' }, 'name'],
        [{ name: 'a/b' }, 'name'],
        [{ timeout: 10 }, 'timeout'],
        [{ timeout: 751 }, 'timeout'],
        [{ linear_deflection: 0 }, 'linear_deflection'],
        [{ angular_deflection: -1 }, 'angular_deflection'],
    ];
    for (const [args, needle] of cases) {
        const r = await deliver.execute(args);
        assert.equal(r.ok, false, JSON.stringify(args));
        assert.equal(r.code, 'INVALID_ARGS', JSON.stringify(args) + ' → ' + String(r.code));
        assert.ok(String(r.text).includes(needle), JSON.stringify(args) + ' text=' + String(r.text));
    }
    assert.equal(calls, 0, '非法参数不应发起 RPC');
});
ta('host: v2.13.0 fc_deliver 格式边界：step/stl 之外明确拒绝并指引 fc_export', async () => {
    let calls = 0;
    const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: async () => { calls += 1; throw new Error('不应发起 RPC'); } });
    const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
    for (const fmt of ['3mf', 'glb', 'iges', 'brep']) {
        const r = await deliver.execute({ formats: fmt });
        assert.equal(r.ok, false, fmt);
        assert.equal(r.code, 'INVALID_ARGS', fmt);
        assert.ok(String(r.text).includes('fc_export'), fmt + ' text=' + String(r.text));
    }
    assert.equal(calls, 0);
});
ta('host: v2.13.0 fc_deliver cleanup_on_failure=true 失败后删除本次新建文件，manifest 保留', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { failFormat: 'stl' }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({
            doc_name: 'Doc', out_dir: tmp, name: 'cleanup', formats: 'step,stl', cleanup_on_failure: true,
        });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'DELIVER_EXPORT_FAILED');
        assert.equal(existsSync(path.join(tmp, 'cleanup.step')), false);
        assert.equal(existsSync(path.join(tmp, 'cleanup.stl')), false);
        assert.ok(existsSync(r.manifest));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.cleanup.requested, true);
        assert.deepEqual(m.cleanup.failed, []);
        assert.ok(m.cleanup.removed.includes(path.join(tmp, 'cleanup.step')));
        assert.ok(m.cleanup.removed.includes(path.join(tmp, 'cleanup.stl')));
        assert.ok(String(r.text).includes('cleanup: 已删除本次新建文件 2 个'), String(r.text));
        assert.equal(m.failure.code, 'DELIVER_EXPORT_FAILED');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.13.0 fc_deliver cleanup_on_failure 默认 false 保留现场，true 且目标已存在则前置拒绝', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { failFormat: 'stl' }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'keep', formats: 'step,stl' });
        assert.equal(r.code, 'DELIVER_EXPORT_FAILED');
        assert.ok(existsSync(path.join(tmp, 'keep.step')));
        assert.ok(existsSync(path.join(tmp, 'keep.stl')));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.cleanup, undefined);
        const before = readFileSync(path.join(tmp, 'keep.step'), 'utf8');
        let calls = 0;
        const blocked = createToolSpecs(fakeCtx, { rpcImpl: async () => { calls += 1; throw new Error('不应发起 RPC'); } })
            .find((s) => s.spec.name === 'fc_deliver').spec;
        const b = await blocked.execute({
            doc_name: 'Doc', out_dir: tmp, name: 'keep', formats: 'step', cleanup_on_failure: true,
        });
        assert.equal(b.ok, false);
        assert.equal(b.code, 'INVALID_ARGS');
        assert.ok(String(b.text).includes('目标文件不存在'), String(b.text));
        assert.equal(calls, 0);
        assert.equal(readFileSync(path.join(tmp, 'keep.step'), 'utf8'), before);
        assert.equal(existsSync(path.join(tmp, 'keep.manifest.json')), true, '原失败 manifest 应保留');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.13.0 fc_deliver cleanup 失败不掩盖原始失败码', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        // 让导出回执指向一个同名目录：sha256 计算失败触发 DELIVER_EXPORT_FAILED，
        // 随后 cleanup 尝试 unlink 目录也失败 → 原始失败码必须保留。
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { dirFormat: 'step' }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({
            doc_name: 'Doc', out_dir: tmp, name: 'cleanupfail', formats: 'step', cleanup_on_failure: true,
        });
        assert.equal(r.ok, false);
        assert.equal(r.code, 'DELIVER_EXPORT_FAILED');
        assert.ok(String(r.text).includes('cleanup 失败'), String(r.text));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.failure.code, 'DELIVER_EXPORT_FAILED');
        assert.equal(m.cleanup.requested, true);
        assert.equal(m.cleanup.failed.length, 1);
        assert.equal(m.cleanup.failed[0].path, path.join(tmp, 'cleanupfail.step'));
        assert.equal(m.exports[0].sha256, null);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.13.0 fc_deliver_verify 校验 @2 交付包 → pass，篡改同长度文件 → fail', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const verify = fakeSpecs.find((s) => s.spec.name === 'fc_deliver_verify').spec;
        const built = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'verify', formats: 'step,stl' });
        assert.equal(built.code, 'DELIVER_PASS');
        assert.equal(verify.isConcurrencySafe(), true);
        const beforeCalls = log.length;
        const r = await verify.execute({ manifest: built.manifest });
        assert.equal(r.ok, true, String(r.text));
        assert.equal(r.code, 'DELIVER_VERIFY_PASS');
        assert.equal(r.report.ok, true);
        assert.equal(r.report.checked, 2);
        assert.equal(r.report.schema, 'dsh-freecad-plugin/deliver-manifest@2');
        assert.equal(r.report.manifest, built.manifest);
        assert.deepEqual(r.report.errors, []);
        assert.equal(log.length, beforeCalls, 'verify 不应发起 RPC');

        const stepPath = path.join(tmp, 'verify.step');
        const content = readFileSync(stepPath, 'utf8');
        writeFileSync(stepPath, content.replace('x', 'y'));
        const bad = await verify.execute({ manifest: built.manifest });
        assert.equal(bad.ok, false);
        assert.equal(bad.code, 'DELIVER_VERIFY_FAILED');
        assert.equal(bad.report.ok, false);
        assert.equal(bad.report.checked, 2);
        assert.ok(bad.report.errors.some((e) => e.reason === 'md5_mismatch'));
        assert.ok(bad.report.errors.some((e) => e.reason === 'sha256_mismatch'));
        assert.ok(!bad.report.errors.some((e) => e.reason === 'bytes_mismatch'), '同长度篡改不应触发 bytes_mismatch');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.13.0 fc_deliver_verify 支持 @1 / 缺文件 / 非法 JSON / 缺参数', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const verify = createToolSpecs(fakeCtx, { rpcImpl: async () => { throw new Error('不应发起 RPC'); } })
            .find((s) => s.spec.name === 'fc_deliver_verify').spec;
        const missing = await verify.execute({ manifest: path.join(tmp, 'nope.json') });
        assert.equal(missing.code, 'DELIVER_VERIFY_FAILED');
        assert.equal(missing.error.details.reason, 'missing');
        const badPath = path.join(tmp, 'bad.json');
        writeFileSync(badPath, '{not json');
        const bad = await verify.execute({ manifest: badPath });
        assert.equal(bad.code, 'DELIVER_VERIFY_FAILED');
        assert.equal(bad.error.details.reason, 'bad_json');
        const noArg = await verify.execute({});
        assert.equal(noArg.code, 'INVALID_ARGS');

        const file = path.join(tmp, 'legacy.step');
        const body = 'legacy-step';
        writeFileSync(file, body);
        const legacyPath = path.join(tmp, 'legacy.manifest.json');
        writeFileSync(legacyPath, JSON.stringify({
            schema: 'dsh-freecad-plugin/deliver-manifest@1', tool: 'fc_deliver', version: '2.12.0', status: 'delivered',
            exports: [{ format: 'step', ok: true, code: 'OK', path: file, bytes: Buffer.byteLength(body), md5: createHash('md5').update(body).digest('hex') }],
        }));
        const legacy = await verify.execute({ manifest: legacyPath });
        assert.equal(legacy.ok, true, String(legacy.text));
        assert.equal(legacy.code, 'DELIVER_VERIFY_PASS');
        assert.equal(legacy.report.checked, 1);
        assert.equal(legacy.report.schema, 'dsh-freecad-plugin/deliver-manifest@1');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.13.0 fc_deliver_verify 对 failed manifest / @2 缺 sha256 的严格校验', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const fakeSpecs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { failFormat: 'stl' }) });
        const deliver = fakeSpecs.find((s) => s.spec.name === 'fc_deliver').spec;
        const verify = fakeSpecs.find((s) => s.spec.name === 'fc_deliver_verify').spec;
        const failed = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'failed', formats: 'step,stl' });
        assert.equal(failed.code, 'DELIVER_EXPORT_FAILED');
        const bad = await verify.execute({ manifest: failed.manifest });
        assert.equal(bad.code, 'DELIVER_VERIFY_FAILED');
        assert.ok(bad.report.errors.some((e) => e.reason === 'not_delivered'));

        const file = path.join(tmp, 'v2.step');
        const body = 'v2-body';
        writeFileSync(file, body);
        const manifestPath = path.join(tmp, 'v2.manifest.json');
        writeFileSync(manifestPath, JSON.stringify({
            schema: 'dsh-freecad-plugin/deliver-manifest@2', tool: 'fc_deliver', version: '2.13.0', freecad_version: null,
            status: 'delivered', requested_formats: ['step'], params: { linear_deflection: 0.1, angular_deflection: 0.5 },
            exports: [{ format: 'step', ok: true, code: 'OK', path: file, bytes: Buffer.byteLength(body), md5: createHash('md5').update(body).digest('hex') }],
        }));
        const strict = await verify.execute({ manifest: manifestPath });
        assert.equal(strict.code, 'DELIVER_VERIFY_FAILED');
        assert.ok(strict.report.errors.some((e) => e.reason === 'missing_sha256'));
        const loose = await verify.execute({ manifest: manifestPath, strict: false });
        assert.equal(loose.ok, true, String(loose.text));
        assert.equal(loose.code, 'DELIVER_VERIFY_PASS');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.14.0 fc_deliver drawing 默认 none 不调用 TechDraw，manifest.drawing 为空', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const deliver = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log) }).find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'nodraw', formats: 'step,stl' });
        assert.equal(r.code, 'DELIVER_PASS', String(r.text));
        assert.equal(log.filter((c) => c.py.includes('FC_TECHDRAW_JSON')).length, 0, 'none 不应调用 TechDraw');
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.deepEqual(m.drawing, []);
        assert.equal(m.exports.length, 2);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.14.0 fc_deliver drawing_format / drawing_views / drawing_scale 非法 → INVALID_ARGS 且不发起 RPC', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const deliver = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log) }).find((s) => s.spec.name === 'fc_deliver').spec;
        const bad = [
            { drawing_format: 'dxf' },
            { drawing_format: 'pdf', drawing_views: 'front,diag' },
            { drawing_views: 'front,up' },
            { drawing_scale: 0 },
            { drawing_scale: -1 },
        ];
        for (const extra of bad) {
            log.length = 0;
            const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'bad', formats: 'step', ...extra });
            assert.equal(r.code, 'INVALID_ARGS', JSON.stringify(extra) + ' → ' + r.code);
            assert.equal(log.length, 0, '非法 drawing 参数不应发起 RPC');
        }
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.14.0 fc_deliver drawing both → manifest.drawing 两条 + verify 通过（checked=4）', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const specs = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log) });
        const deliver = specs.find((s) => s.spec.name === 'fc_deliver').spec;
        const verify = specs.find((s) => s.spec.name === 'fc_deliver_verify').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'draw', formats: 'step,stl', drawing_format: 'both' });
        assert.equal(r.code, 'DELIVER_PASS', String(r.text));
        assert.equal(log.filter((c) => c.py.includes('FC_TECHDRAW_JSON')).length, 2, 'both 应调用 TechDraw 两次');
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.drawing.length, 2);
        assert.deepEqual(m.drawing.map((d) => d.format), ['pdf', 'svg']);
        for (const d of m.drawing) {
            assert.equal(d.ok, true);
            assert.equal(d.code, 'OK');
            assert.equal(d.verify, null, 'TechDraw 不回读，verify 应为 null');
            assert.match(String(d.sha256), /^[0-9a-f]{64}$/);
            assert.ok(existsSync(d.path));
            assert.equal(readFileSync(d.path).length, d.bytes);
        }
        const v = await verify.execute({ manifest: r.manifest });
        assert.equal(v.ok, true, String(v.text));
        assert.equal(v.report.checked, 4, 'exports 2 + drawing 2');
        assert.deepEqual(v.report.errors, []);
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.14.0 fc_deliver drawing 失败 → DELIVER_DRAWING_FAILED，manifest failed，cleanup 删本次文件', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-deliver-'));
    try {
        const log = [];
        const deliver = createToolSpecs(fakeCtx, { rpcImpl: makeDeliverRpc(log, { failDrawing: 'pdf' }) }).find((s) => s.spec.name === 'fc_deliver').spec;
        const r = await deliver.execute({ doc_name: 'Doc', out_dir: tmp, name: 'dfail', formats: 'step', drawing_format: 'pdf', cleanup_on_failure: true });
        assert.equal(r.code, 'DELIVER_DRAWING_FAILED', String(r.text));
        const m = JSON.parse(readFileSync(r.manifest, 'utf8'));
        assert.equal(m.status, 'failed');
        assert.equal(m.failure.code, 'DELIVER_DRAWING_FAILED');
        assert.equal(m.failure.details.step, 'drawing');
        assert.equal(m.drawing.length, 1);
        assert.equal(m.drawing[0].ok, false);
        assert.ok(m.cleanup && m.cleanup.requested === true);
        assert.equal(existsSync(path.join(tmp, 'dfail.step')), false, 'cleanup 应删已导出的 step');
        assert.equal(existsSync(r.manifest), true, 'manifest 保留');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
ta('host: v2.14.0 fc_partdesign plate / standoff 非法参数 → INVALID_ARGS 且不发起 RPC', async () => {
    const log = [];
    const pd = createToolSpecs(fakeCtx, { rpcImpl: async (method, args) => { log.push(args); return { ok: true, result: { success: true, message: '' } }; } }).find((s) => s.spec.name === 'fc_partdesign').spec;
    const bad = [
        { template: 'plate', length: 0 },
        { template: 'plate', width: -5 },
        { template: 'plate', hole_inset: 1, hole_dia: 6 },
        { template: 'plate', length: 12, hole_dia: 6, hole_inset: 4 },
        { template: 'plate', center_bore_dia: -1 },
        { template: 'plate', length: 20, width: 20, center_bore_dia: 20 },
        { template: 'plate', length: 20, width: 20, hole_dia: 6, hole_inset: 4, center_bore_dia: 12 },
        { template: 'standoff', outer_dia: 0 },
        { template: 'standoff', height: -1 },
        { template: 'standoff', inner_dia: 10, outer_dia: 10 },
        { template: 'standoff', inner_dia: -1 },
    ];
    for (const args of bad) {
        log.length = 0;
        const r = await pd.execute({ action: 'template', doc_name: 'Doc', ...args }, {});
        assert.equal(r.code, 'INVALID_ARGS', JSON.stringify(args) + ' → ' + r.code + ' ' + String(r.text).slice(0, 80));
        assert.equal(log.length, 0, '非法模板参数不应发起 RPC');
    }
});
ta('host: v2.14.0 fc_partdesign plate / standoff 合法参数 → 脚本透传模板函数', async () => {
    const log = [];
    const pd = createToolSpecs(fakeCtx, { rpcImpl: async (method, args) => { log.push(args); return { ok: true, result: { success: true, message: 'FC_PARTDESIGN_JSON' + JSON.stringify({ valid: true, solids: 1, volume: 100, template: 'plate' }) + '\n' } }; } }).find((s) => s.spec.name === 'fc_partdesign').spec;
    const plate = await pd.execute({ action: 'template', template: 'plate', doc_name: 'Doc', length: 80, width: 60, thickness: 6, hole_dia: 6, hole_inset: 8, center_bore_dia: 0 }, {});
    assert.equal(plate.code, 'OK', String(plate.text));
    assert.ok(String(log[0][0]).includes('_pd_tpl_plate'), 'plate 脚本应含 _pd_tpl_plate');
    log.length = 0;
    const standoff = await pd.execute({ action: 'template', template: 'standoff', doc_name: 'Doc', outer_dia: 10, inner_dia: 4, height: 12 }, {});
    assert.equal(standoff.code, 'OK', String(standoff.text));
    assert.ok(String(log[0][0]).includes('_pd_tpl_standoff'), 'standoff 脚本应含 _pd_tpl_standoff');
});
ta('host: v2.14.0 fc_techdraw_export 成功回执带结构化 result（文本格式不变）', async () => {
    const td = createToolSpecs(fakeCtx, { rpcImpl: async () => ({ ok: true, result: { success: true, message: 'FC_TECHDRAW_JSON' + JSON.stringify({ path: 'C:/x/y.pdf', format: 'pdf', bytes: 99, md5: 'a'.repeat(32), doc: 'Doc', page: 'Page', views: ['front'], objects: ['Part'] }) + '\n' } }) }).find((s) => s.spec.name === 'fc_techdraw_export').spec;
    const r = await td.execute({ format: 'pdf', doc_name: 'Doc' }, {});
    assert.equal(r.ok, true);
    assert.equal(r.code, 'OK');
    assert.ok(r.result, '应有结构化 result');
    assert.equal(r.result.format, 'pdf');
    assert.equal(r.result.bytes, 99);
    assert.equal(r.result.md5, 'a'.repeat(32));
    assert.ok(String(r.text).includes('工程图导出完成'), '文本格式不变');
});
ta('host: v2.12.0 fc_export 成功 / 回读失败回执都带结构化 result + verify', async () => {
    const makeRpc = (verify) => async (method, args) => {
        const py = String(args[0]);
        const fmt = JSON.parse(/^fmt = (".*")$/m.exec(py)[1]);
        return { ok: true, result: { success: true, message: 'FC_EXPORT_JSON' + JSON.stringify({
            path: 'C:/tmp/x.' + (fmt === 'step' ? 'step' : fmt), format: fmt, bytes: 42, md5: 'c'.repeat(32),
            doc: 'Doc', objects: ['Part'], verify,
        }) + '\n' } };
    };
    const good = createToolSpecs(fakeCtx, { rpcImpl: makeRpc({ ok: true, reopened: true, bytes: 42, solids: 1, volume_mm3: 1000, bbox_mm: [1, 1, 1] }) })
        .find((s) => s.spec.name === 'fc_export').spec;
    const a = await good.execute({ format: 'step', doc_name: 'Doc' });
    assert.equal(a.ok, true);
    assert.equal(a.code, 'OK');
    assert.equal(a.result.format, 'step');
    assert.equal(a.result.path, 'C:/tmp/x.step');
    assert.equal(a.result.bytes, 42);
    assert.equal(a.result.md5, 'c'.repeat(32));
    assert.equal(a.verify.ok, true);
    const bad = createToolSpecs(fakeCtx, { rpcImpl: makeRpc({ ok: false, reopened: true, bytes: 42, solids: 0, error: 'bad' }) })
        .find((s) => s.spec.name === 'fc_export').spec;
    const b = await bad.execute({ format: 'stl', doc_name: 'Doc' });
    assert.equal(b.ok, false);
    assert.equal(b.code, 'EXPORT_VERIFY_FAILED');
    assert.equal(b.result.format, 'stl');
    assert.equal(b.result.path, 'C:/tmp/x.stl');
    assert.equal(b.verify.ok, false);
});

// ── v2.15.0：fc_cam（CAM 平面立铣）──
function makeCamRpc(log, overrides = {}) {
    return async (method, args, timeoutMs) => {
        const py = String(args?.[0] ?? '');
        log.push({ method, args, timeoutMs, py });
        if (py.includes('FC_CAM_JSON')) {
            if (overrides.err)
                return { ok: true, result: { success: true, message: 'FC_CAM_ERR' + JSON.stringify(overrides.err) + '\n' } };
            if (overrides.still)
                return { ok: true, result: { success: false, mutation_outcome: 'still_running', task_id: 'fc:88', error: 'GUI dispatch timed out' } };
            const info = overrides.info ?? {
                op: 'face', model: 'Part', job: 'Job_Part_face', tool_dia: 6, tool_number: 1, commands: 34,
                stock_top: 20, depth: 2, cycle_time: 12.5, faces: null,
                path_bbox: { xmin: -4, xmax: 44, ymin: -1, ymax: 38, zmin: 18, zmax: 18 },
                gates: { compute: true, bounds: true, post: true },
                gcode: { path: 'C:/x/face.ngc', bytes: 1831, processor: 'generic' },
            };
            return { ok: true, result: { success: true, message: 'FC_CAM_JSON' + JSON.stringify(info) + '\n' } };
        }
        throw new Error('unexpected script');
    };
}
ta('host: v2.15.0 fc_cam 成功回执 → CAM_PASS + result / text', async () => {
    const log = [];
    const specs = createToolSpecs(fakeCtx, { rpcImpl: makeCamRpc(log) });
    const spec = specs.find((s) => s.spec.name === 'fc_cam').spec;
    const r = await spec.execute({ op: 'face', model: 'Part', depth: 2, tool_dia: 6, gcode_path: 'C:/x/face.ngc' }, {});
    assert.equal(r.ok, true);
    assert.equal(r.code, 'CAM_PASS');
    assert.ok(String(r.text).includes('✓ fc_cam [face]'), String(r.text).slice(0, 200));
    assert.ok(String(r.text).includes('gcode: generic'), String(r.text).slice(0, 300));
    assert.equal(r.result.commands, 34);
    assert.equal(log.length, 1, 'calls=' + String(log.length));
    assert.equal(log[0].method, 'execute_code');
});
ta('host: v2.15.0 fc_cam FC_CAM_ERR → CAM_FAILED + error.details.stage', async () => {
    const specs = createToolSpecs(fakeCtx, { rpcImpl: makeCamRpc([], { err: { stage: 'bounds', message: 'toolpath bbox outside' } }) });
    const spec = specs.find((s) => s.spec.name === 'fc_cam').spec;
    const r = await spec.execute({ op: 'pocket', model: 'Part', depth: 5, tool_dia: 6 }, {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'CAM_FAILED');
    assert.equal(r.error.details.stage, 'bounds');
    assert.ok(String(r.text).includes('bounds'), String(r.text).slice(0, 200));
});
ta('host: v2.15.0 fc_cam 非法参数 → INVALID_ARGS 且不发起 RPC', async () => {
    const log = [];
    const specs = createToolSpecs(fakeCtx, { rpcImpl: makeCamRpc(log) });
    const spec = specs.find((s) => s.spec.name === 'fc_cam').spec;
    const cases = [
        [{ op: 'surfacing', model: 'P', depth: 2, tool_dia: 6 }, 'op 只支持'],
        [{ op: 'face', depth: 2, tool_dia: 6 }, 'model 必填'],
        [{ op: 'face', model: 'P', depth: 0, tool_dia: 6 }, 'depth'],
        [{ op: 'face', model: 'P', depth: 2, tool_dia: 0 }, 'tool_dia'],
        [{ op: 'profile', model: 'P', depth: 2, tool_dia: 6, stepover: 50 }, 'stepover 仅用于'],
        [{ op: 'face', model: 'P', depth: 2, tool_dia: 6, side: 'inside' }, 'side 仅用于'],
        [{ op: 'face', model: 'P', depth: 2, tool_dia: 6, faces: ['Face1'] }, 'face 不需要 faces'],
        [{ op: 'pocket', model: 'P', depth: 2, tool_dia: 6, faces: 'Face1' }, 'faces 必须是'],
        [{ op: 'pocket', model: 'P', depth: 2, tool_dia: 6, faces: ['F1'] }, '非法面名'],
        [{ op: 'face', model: 'P', depth: 2, tool_dia: 6, spindle_dir: 'up' }, 'spindle_dir 只支持'],
    ];
    for (const [args, needle] of cases) {
        const r = await spec.execute(args, {});
        assert.equal(r.ok, false, JSON.stringify(args) + ' ok');
        assert.equal(r.code, 'INVALID_ARGS', JSON.stringify(args) + ' code=' + String(r.code));
        assert.ok(String(r.text).includes(needle), JSON.stringify(args) + ' → ' + String(r.text).slice(0, 160));
    }
    assert.equal(log.length, 0, '非法参数不应发起 RPC，calls=' + String(log.length));
});
ta('host: v2.15.0 fc_cam still_running → TIMEOUT_STILL_RUNNING + task_id', async () => {
    const specs = createToolSpecs(fakeCtx, { rpcImpl: makeCamRpc([], { still: true }) });
    const spec = specs.find((s) => s.spec.name === 'fc_cam').spec;
    const r = await spec.execute({ op: 'face', model: 'P', depth: 2, tool_dia: 6 }, {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(r.task_id, 'fc:88');
});

for (const [name, fn] of asyncQueue) {
    try {
        await fn();
        passed++;
        console.error('✓ ' + name);
    }
    catch (e) {
        failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
        console.error('✗ ' + name);
    }
}

console.log('');
console.log('HOST: ' + String(passed) + ' passed, ' + String(failures.length) + ' failed');
if (failures.length) {
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('HOST_DONE');
process.exit(0);
