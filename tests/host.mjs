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
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToolSpecs, VERSION, T } from '../lib/tool-specs.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const EXPECTED = [
    'fc_health', 'fc_scene_info', 'fc_rt_do', 'fc_rt_see', 'fc_audit', 'fc_export',
    'fc_rt_do_async', 'fc_rt_job', 'fc_obj_create', 'fc_obj_edit', 'fc_obj_delete', 'fc_obj_get',
    'fc_selection', 'fc_task_status', 'fc_snapshot', 'fc_restore', 'fc_fem_run', 'fc_parts_list',
    'fc_part_insert', 'fc_reload_document', 'fc_comment_create', 'fc_comment_list',
    'fc_comment_update', 'fc_comment_delete', 'fc_comment_confirm', 'fc_audit_mesh',
    'fc_mesh_repair', 'fc_sketch', 'fc_spreadsheet', 'fc_partdesign', 'fc_measure', 'fc_launch', 'fc_assembly',
];
const REMOVED = ['fc_techdraw_export', 'fc_techdraw_dimension', 'fc_export_dxf'];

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

t('host: 工具面 33 个，名字与 manifest 完全一致', () => {
    assert.equal(specs.length, 33);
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
t('host: 已移除的 TechDraw/DXF 工具不在工具面', () => {
    for (const name of REMOVED)
        assert.equal(names.includes(name), false, name + ' 仍被注册');
    assert.equal('techdraw' in T, false);
});
t('host: VERSION 与 package.json 一致且为 2.2.1', () => {
    const pkg = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    assert.equal(VERSION, '2.2.1');
    assert.equal(pkg.version, VERSION);
});
t('host: 超时预算覆盖内部最坏值', () => {
    assert.ok(T.health >= 33000, 'health=' + T.health);
    assert.ok(T.scene >= 85000, 'scene=' + T.scene);
    assert.ok(T.see >= 140000, 'see=' + T.see);
    assert.ok(T.do >= 1815000, 'do=' + T.do);
    assert.ok(T.export >= 1815000, 'export=' + T.export);
    assert.ok(T.fem >= 1815000, 'fem=' + T.fem);
    assert.ok(T.measure >= 1815000, 'measure=' + T.measure);
    assert.ok(T.assembly >= 1815000, 'assembly=' + T.assembly);
    assert.ok(T.reload >= 90000, 'reload=' + T.reload);
});

ta('host: fc_rt_do 空 code 被拦截（不发起 RPC）', async () => {
    const r = await byName('fc_rt_do').spec.execute({ code: '   ' });
    assert.ok(String(r.text).includes('code 为空'));
});
ta('host: fc_export 拒绝不支持的 format', async () => {
    const r = await byName('fc_export').spec.execute({ format: 'dxf' });
    assert.ok(String(r.text).includes('只支持 glb / step / stl / 3mf'));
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
t('host: 写工具的 dry_run / 导出的 verify 参数契约', () => {
    for (const name of ['fc_sketch', 'fc_spreadsheet', 'fc_partdesign', 'fc_assembly'])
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
