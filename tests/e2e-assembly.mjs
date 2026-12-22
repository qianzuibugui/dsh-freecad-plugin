/**
 * 装配 e2e（v2.2.0）：真 FreeCAD + addon RPC，走 fc_assembly 工具层（createToolSpecs → execute）。
 *
 * 两段：
 *   A) 两个方块 + Revolute 关节：create → add_part（移入 / App::Link）→ ground → add_joint →
 *      drive 90 → drive 0 → release → suppress → explode → resume → dry_run → delete → status
 *   B) 曲柄滑块（crank-slider）用 fc_assembly 从零装配：4 零件 + 4 关节（3 Revolute + 1 Slider，显式 JCS）→
 *      solve 0 → drive J1 60 → Crank yaw 60° / Rod yaw −21.152° / 滑块销 x 186.9151（解析式）→ drive 30 回位 → release
 *   C) 非 Z 轴 Revolute drive（v2.6.1）：绕 X / Y / 斜轴 60° 按关节 JCS 局部 Z 量转角
 *   D) 其余 7 种关节 smoke（v2.8.0）：Fixed / Cylindrical / Ball / Distance / Angle / Perpendicular / Parallel
 *      —— FreeCAD 26.3 探针结论：前五种 + Perpendicular（非平行初始位形）稳定强制几何不变量；
 *      Parallel 为 experimental（两 JCS 恰垂直且共轴的初始位形不收敛），e2e 用一般 45° 初始位形。
 *
 * 跑法：node tests/e2e-assembly.mjs   （需要 FreeCAD 已启动 + addon RPC 9875）
 * 任何断言失败 exit 1。
 */
import { rpcCall } from '../lib/rpc.js';
import { createToolSpecs } from '../lib/tool-specs.js';

const failures = [];
const report = [];
const say = (k, v) => {
    report.push(k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 300));
    console.error('· ' + k);
};
const expect = (k, cond, detail) => {
    if (!cond)
        failures.push(k + (detail ? ': ' + String(detail).slice(0, 300) : ''));
};

const specs = createToolSpecs({ get: () => undefined }, {});
const asmSpec = specs.find((s) => s.spec.name === 'fc_assembly');
if (!asmSpec) {
    console.log('E2E_ASSEMBLY_FAIL: fc_assembly 未注册');
    process.exit(1);
}
const asm = asmSpec.spec;
const resOf = (r) => (r && r.result && typeof r.result === 'object' ? r.result : {});
const call = async (args) => {
    const r = await asm.execute(args, {});
    say(args.action + (args.joint ? ':' + args.joint : '') + (args.value !== undefined ? '=' + args.value : ''),
        { ok: r.ok, code: r.code, solve: resOf(r).solve, achieved: resOf(r).achieved });
    return r;
};

// 在线探测：FreeCAD 不在线 → 打 E2E_SKIP 行 + exit 0；DSH_E2E_REQUIRE_ONLINE=1 → 保持原 FAIL 行为。
const ping = await rpcCall('ping', [], { timeoutMs: 8000 });
if (!ping.ok) {
    if (String(process.env.DSH_E2E_REQUIRE_ONLINE || '') === '1') {
        console.log('E2E_ASSEMBLY_FAIL: ping 失败 — ' + String(ping.error));
        process.exit(1);
    }
    console.log('E2E_SKIP: e2e-assembly — FreeCAD RPC 不在线（' + String(ping.error) + '）——跳过；需要在线执行请置 DSH_E2E_REQUIRE_ONLINE=1');
    process.exit(0);
}

const cleanupPy =
    'import FreeCAD as App\n' +
    'for n in list(App.listDocuments()):\n' +
    '    if n.startswith("fc_assembly_e2e"):\n' +
    '        App.closeDocument(n)\n' +
    'print("cleaned")';
const clean0 = await rpcCall('execute_code', [cleanupPy, null, false], { timeoutMs: 30000 });
say('cleanup', clean0.ok ? 'ok' : String(clean0.error));

// ─────────────────────────── A) 两个方块 + Revolute ───────────────────────────
const crA = await rpcCall('create_document', ['fc_assembly_e2e'], { timeoutMs: 20000 });
const docA = String(resOf(crA).document_name);
if (!docA) {
    console.log('E2E_ASSEMBLY_FAIL: create_document A 失败 ' + JSON.stringify(crA).slice(0, 300));
    process.exit(1);
}
const buildA = [
    'import FreeCAD as App',
    'doc = App.getDocument(' + JSON.stringify(docA) + ')',
    'b1 = doc.addObject("Part::Box", "Box1"); b1.Length = 40; b1.Width = 40; b1.Height = 10',
    'b2 = doc.addObject("Part::Box", "Box2"); b2.Length = 20; b2.Width = 10; b2.Height = 10; b2.Placement.Base = App.Vector(10, 15, 0)',
    'doc.recompute()',
    'print("BOXES_READY")',
].join('\n');
const buildAr = await rpcCall('execute_code', [buildA, null, false], { timeoutMs: 60000 });
expect('A.build', buildAr.ok, JSON.stringify(buildAr).slice(0, 200));

let r = await call({ action: 'create', doc_name: docA, assembly: 'Asm' });
expect('A.create', r.ok === true && resOf(r).created === true && resOf(r).joint_group === 'Joints', JSON.stringify(resOf(r)).slice(0, 200));

r = await call({ action: 'add_part', doc_name: docA, source: 'Box1' });
expect('A.add_part', r.ok === true && resOf(r).part === 'Box1' && resOf(r).linked === false);

r = await call({ action: 'add_part', doc_name: docA, source: 'Box2' });
expect('A.add_part2', r.ok === true && Array.isArray(resOf(r).components) && resOf(r).components.length === 2);

r = await call({ action: 'add_part', doc_name: docA, source: 'Box1', link: true, part: 'Link1' });
expect('A.add_link', r.ok === true && resOf(r).linked === true &&
    (resOf(r).components || []).some((c) => c.name === 'Link1' && c.type === 'App::Link'));

r = await call({ action: 'ground', doc_name: docA, part1: 'Box1' });
expect('A.ground', r.ok === true && resOf(r).grounded_part === 'Box1' &&
    (resOf(r).components || []).some((c) => c.name === 'Box1' && c.grounded === true));

r = await call({
    action: 'add_joint', doc_name: docA, joint: 'J1', type: 'Revolute',
    part1: 'Box1', part2: 'Box2', point1: [20, 20, 5], point2: [10, 5, 5],
});
expect('A.add_joint', r.ok === true && resOf(r).solve === 0 && resOf(r).joint === 'J1', String(r.text).slice(0, 300));

r = await call({ action: 'drive', doc_name: docA, joint: 'J1', value: 90 });
let b2 = (resOf(r).components || []).find((c) => c.name === 'Box2') || {};
expect('A.drive90', r.ok === true && resOf(r).solve === 0 && Math.abs(Number(resOf(r).achieved) - 90) < 1e-3, String(r.text).slice(0, 300));
expect('A.drive90.yaw', Math.abs(Number(b2.yaw) - 90) < 1e-3, JSON.stringify(b2));
expect('A.drive90.axis_angle', b2.axis_angle && Math.abs(Number(b2.axis_angle.angle_deg) - 90) < 1e-3 &&
    Array.isArray(b2.axis_angle.axis) && Math.abs(Number(b2.axis_angle.axis[2]) - 1) < 1e-3, JSON.stringify(b2.axis_angle));
expect('A.drive90.pos', Math.abs(Number(b2.pos && b2.pos[0]) - 25) < 1e-2 && Math.abs(Number(b2.pos && b2.pos[1]) - 10) < 1e-2,
    JSON.stringify(b2.pos));

r = await call({ action: 'drive', doc_name: docA, joint: 'J1', value: 0 });
expect('A.drive0', r.ok === true && Math.abs(Number(resOf(r).achieved)) < 1e-3, String(r.text).slice(0, 300));

r = await call({ action: 'release', doc_name: docA, joint: 'J1' });
let j1 = (resOf(r).joints || []).find((j) => j.name === 'J1') || {};
expect('A.release', r.ok === true && resOf(r).solve === 0 && j1.type === 'Revolute' && j1.driven === false, JSON.stringify(j1));

r = await call({ action: 'suppress', doc_name: docA, joint: 'J1', suppressed: true });
j1 = (resOf(r).joints || []).find((j) => j.name === 'J1') || {};
expect('A.suppress', r.ok === true && j1.suppressed === true, JSON.stringify(j1));

r = await call({ action: 'explode', doc_name: docA, moves: [{ part: 'Box2', offset: [0, 30, 0] }] });
b2 = (resOf(r).components || []).find((c) => c.name === 'Box2') || {};
expect('A.explode', r.ok === true && (resOf(r).joints || []).every((j) => j.suppressed === true) &&
    Math.abs(Number(b2.pos && b2.pos[1]) - 45) < 1e-2, JSON.stringify(b2.pos));

r = await call({ action: 'resume', doc_name: docA });
expect('A.resume', r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 200));

// A-txn) 事务：中途抛异常 → abort，文档回到操作前（v2.6.1）
r = await call({ action: 'add_part', doc_name: docA, source: 'Box1', link: true, part: 'LinkBad', placement: { position: [1, 2] } });
expect('A-txn.add_part_failed', r.ok === false, String(r.text).slice(0, 200));
r = await call({ action: 'status', doc_name: docA });
const txnNames = (resOf(r).components || []).map((c) => c.name).sort();
expect('A-txn.add_part_rolled_back', !txnNames.includes('LinkBad') && txnNames.length === 3, txnNames.join(','));
// 合成 solve 失败：_asm_assembly 代理的 solve() 返回 -3 → 必须 abort + rolled_back
const synthPy = [
    'import FreeCAD as App, json',
    'doc = App.getDocument(' + JSON.stringify(docA) + ')',
    'real_asm = _asm_assembly(doc)',
    'class _BadAsm(object):',
    '    def __init__(self, real):',
    '        self._real = real',
    '    def solve(self):',
    '        return -3',
    '    def __getattr__(self, name):',
    '        return getattr(self._real, name)',
    'orig = _asm_assembly',
    'try:',
    '    _asm_assembly = lambda d: _BadAsm(real_asm)',
    '    action = "suppress"',
    '    joint_name = "J1"',
    '    suppressed_flag = True',
    '    out = _asm_main(doc)',
    'finally:',
    '    _asm_assembly = orig',
    'j = doc.getObject("J1")',
    'print("SYNTH " + json.dumps({"solve": out.get("solve"), "rolled_back": out.get("rolled_back"), "suppressed": bool(j.Suppressed)}))',
].join('\n');
const synthR = await rpcCall('execute_code', [synthPy, null, false], { timeoutMs: 60000 });
const synthTxt = String(synthR.result?.message ?? '') + '\n' + String(synthR.result?.output ?? '');
const synthM = /SYNTH (\{[^\r\n]*\})/.exec(synthTxt);
const synth = synthM ? JSON.parse(synthM[1]) : null;
expect('A-txn.solve_failed_rolled_back', synth && synth.solve === -3 && synth.rolled_back === true &&
    synth.suppressed === false, JSON.stringify(synth) + ' raw=' + synthTxt.slice(0, 200));

r = await call({ action: 'add_joint', doc_name: docA, joint: 'JDry', type: 'Fixed', part1: 'Box1', part2: 'Box2', dry_run: true });
expect('A.dry_run', r.ok === true && resOf(r).dry_run === true && resOf(r).reverted === true, JSON.stringify(resOf(r)).slice(0, 200));
r = await call({ action: 'status', doc_name: docA });
expect('A.dry_run.no_residual', r.ok === true && !(resOf(r).joints || []).some((j) => j.name === 'JDry'));

r = await call({ action: 'delete', doc_name: docA, joint: 'J1' });
expect('A.delete', r.ok === true && resOf(r).deleted === 'J1' && (resOf(r).joints || []).length === 0, JSON.stringify(resOf(r).joints));

r = await call({ action: 'status', doc_name: docA });
expect('A.status', r.ok === true && Array.isArray(resOf(r).components) && resOf(r).components.length === 3);

// ─────────────────────────── B) 曲柄滑块（fc_assembly 从零装配）───────────────────────────
const crB = await rpcCall('create_document', ['fc_assembly_e2e_crank'], { timeoutMs: 20000 });
const docB = String(resOf(crB).document_name);
if (!docB) {
    console.log('E2E_ASSEMBLY_FAIL: create_document B 失败 ' + JSON.stringify(crB).slice(0, 300));
    process.exit(1);
}
const buildB = [
    'import FreeCAD as App, Part, math',
    'doc = App.getDocument(' + JSON.stringify(docB) + ')',
    'def _stadium(x1, y1, x2, y2, r, t, hole_r):',
    '    box = Part.makeBox(x2 - x1, 2.0 * r, t, App.Vector(x1, y1 - r, 0))',
    '    c1 = Part.makeCylinder(r, t, App.Vector(x1, y1, 0))',
    '    c2 = Part.makeCylinder(r, t, App.Vector(x2, y2, 0))',
    '    solid = box.fuse(c1).fuse(c2).removeSplitter()',
    '    h1 = Part.makeCylinder(hole_r, t + 2.0, App.Vector(x1, y1, -1))',
    '    h2 = Part.makeCylinder(hole_r, t + 2.0, App.Vector(x2, y2, -1))',
    '    return solid.cut(h1).cut(h2).removeSplitter()',
    'base = doc.addObject("Part::Box", "Base"); base.Length = 260; base.Width = 100; base.Height = 10',
    'crank = doc.addObject("Part::Feature", "Crank"); crank.Shape = _stadium(10, 8, 60, 8, 8, 8, 3.5)',
    'rod = doc.addObject("Part::Feature", "Rod"); rod.Shape = _stadium(0, 6, 120, 6, 6, 8, 3.5)',
    'sl = doc.addObject("Part::Feature", "Slider")',
    'sbox = Part.makeBox(40, 30, 8)',
    'shole = Part.makeCylinder(3.5, 10, App.Vector(20, 15, -1))',
    'sl.Shape = sbox.cut(shole).removeSplitter()',
    'PIVOT = App.Vector(50, 50, 14); A = App.Vector(10, 8, 4); B = App.Vector(60, 8, 4)',
    'C = App.Vector(0, 6, 4); D = App.Vector(120, 6, 4); E = App.Vector(20, 15, 4)',
    'rth = App.Rotation(App.Vector(0, 0, 1), 30.0)',
    'crank.Placement = App.Placement(PIVOT - rth.multVec(A), rth)',
    'p1 = crank.Placement.multVec(B)',
    'dy = p1.y - 50.0',
    'dx = math.sqrt(max(0.0, 120.0 ** 2 - dy ** 2))',
    'phi = math.degrees(math.atan2(-dy, dx))',
    'rph = App.Rotation(App.Vector(0, 0, 1), phi)',
    'rod.Placement = App.Placement(p1 - rph.multVec(C) + App.Vector(0, 0, 8), rph)',
    'p2 = rod.Placement.multVec(D)',
    'sl.Placement = App.Placement(App.Vector(p2.x - 20.0, p2.y - 15.0, 10.0), App.Rotation())',
    'doc.recompute()',
    'print("CRANK_READY", round(p2.x, 6), round(p2.y, 6))',
].join('\n');
const buildBr = await rpcCall('execute_code', [buildB, null, false], { timeoutMs: 90000 });
expect('B.build', buildBr.ok, JSON.stringify(buildBr).slice(0, 300));
say('B.build', String((buildBr.result && buildBr.result.output) || '').slice(0, 200));

r = await call({ action: 'create', doc_name: docB, assembly: 'Assembly' });
expect('B.create', r.ok === true && resOf(r).created === true);
for (const p of ['Base', 'Crank', 'Rod', 'Slider']) {
    r = await call({ action: 'add_part', doc_name: docB, source: p });
    expect('B.add_part.' + p, r.ok === true, String(r.text).slice(0, 200));
}
r = await call({ action: 'ground', doc_name: docB, part1: 'Base' });
expect('B.ground', r.ok === true && resOf(r).grounded_part === 'Base');

const pinX30 = 50 + 50 * Math.cos(Math.PI / 6) + Math.sqrt(120 * 120 - Math.pow(50 * Math.sin(Math.PI / 6), 2));
const jointDefs = [
    { joint: 'J1_BaseCrank', type: 'Revolute', part1: 'Base', part2: 'Crank', point1: [50, 50, 14], point2: [10, 8, 4] },
    { joint: 'J2_CrankRod', type: 'Revolute', part1: 'Crank', part2: 'Rod', point1: [60, 8, 4], point2: [0, 6, -4] },
    { joint: 'J3_RodSlider', type: 'Revolute', part1: 'Rod', part2: 'Slider', point1: [120, 6, -4], point2: [20, 15, 4] },
    { joint: 'J4_SliderBase', type: 'Slider', part1: 'Slider', part2: 'Base', point1: [20, 15, 4], point2: [pinX30, 50, 14], axis1: [1, 0, 0], axis2: [1, 0, 0] },
];
for (const jd of jointDefs) {
    r = await call(Object.assign({ action: 'add_joint', doc_name: docB }, jd));
    expect('B.add_joint.' + jd.joint, r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 300));
}

r = await call({ action: 'solve', doc_name: docB });
let comps = resOf(r).components || [];
let crank = comps.find((c) => c.name === 'Crank') || {};
let rod = comps.find((c) => c.name === 'Rod') || {};
let slider = comps.find((c) => c.name === 'Slider') || {};
expect('B.solve', r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 200));
expect('B.solve.crank', Math.abs(Number(crank.yaw) - 30) < 1e-3, JSON.stringify(crank));
expect('B.solve.rod', Math.abs(Number(rod.yaw) + 12.0247) < 1e-2, JSON.stringify(rod));
expect('B.solve.slider', Math.abs(Number(slider.pos && slider.pos[0]) - (pinX30 - 20)) < 1e-2, JSON.stringify(slider.pos));

r = await call({ action: 'drive', doc_name: docB, joint: 'J1_BaseCrank', value: 60 });
comps = resOf(r).components || [];
crank = comps.find((c) => c.name === 'Crank') || {};
rod = comps.find((c) => c.name === 'Rod') || {};
slider = comps.find((c) => c.name === 'Slider') || {};
expect('B.drive60', r.ok === true && resOf(r).solve === 0 && Math.abs(Number(resOf(r).achieved) - 60) < 1e-3, String(r.text).slice(0, 300));
expect('B.drive60.crank', Math.abs(Number(crank.yaw) - 60) < 1e-3, JSON.stringify(crank));
expect('B.drive60.rod', Math.abs(Number(rod.yaw) + 21.152) < 1e-2, JSON.stringify(rod));
expect('B.drive60.slider', Math.abs(Number(slider.pos && slider.pos[0]) - 166.9151) < 1e-2, JSON.stringify(slider.pos));
const pinX60 = 50 + 50 * Math.cos(Math.PI / 3) + Math.sqrt(120 * 120 - Math.pow(50 * Math.sin(Math.PI / 3), 2));
expect('B.drive60.analytic', Math.abs(Number(slider.pos && slider.pos[0]) + 20 - pinX60) < 1e-2, 'pin=' + (Number(slider.pos && slider.pos[0]) + 20) + ' expect=' + pinX60);

r = await call({ action: 'drive', doc_name: docB, joint: 'J1_BaseCrank', value: 30 });
slider = (resOf(r).components || []).find((c) => c.name === 'Slider') || {};
expect('B.drive30.back', r.ok === true && Math.abs(Number(resOf(r).achieved) - 30) < 1e-3 &&
    Math.abs(Number(slider.pos && slider.pos[0]) - (pinX30 - 20)) < 1e-2, String(r.text).slice(0, 200));

// 195° → yaw 读回 −165°（回绕）。v2.2.1：按模 360 比较，不能误判 ASSEMBLY_DRIVE_FAILED。
r = await call({ action: 'drive', doc_name: docB, joint: 'J1_BaseCrank', value: 195 });
comps = resOf(r).components || [];
crank = comps.find((c) => c.name === 'Crank') || {};
expect('B.drive195.wrap', r.ok === true && resOf(r).solve === 0 && Math.abs(Number(resOf(r).achieved) - 195) < 1e-3,
    String(r.text).slice(0, 300));
expect('B.drive195.yaw', Math.abs(Number(crank.yaw) + 165) < 1e-2, JSON.stringify(crank));
r = await call({ action: 'drive', doc_name: docB, joint: 'J1_BaseCrank', value: 30 });
expect('B.drive30.after195', r.ok === true && Math.abs(Number(resOf(r).achieved) - 30) < 1e-3, String(r.text).slice(0, 200));

r = await call({ action: 'release', doc_name: docB, joint: 'J1_BaseCrank' });
j1 = (resOf(r).joints || []).find((j) => j.name === 'J1_BaseCrank') || {};
expect('B.release', r.ok === true && resOf(r).solve === 0 && j1.type === 'Revolute' && j1.driven === false, JSON.stringify(j1));

r = await call({ action: 'status', doc_name: docB });
expect('B.status', r.ok === true && (resOf(r).joints || []).length === 4 && (resOf(r).components || []).length === 4);

// ─────────────────────────── C) 非 Z 轴 Revolute drive（v2.6.1）───────────────────────────
// 关节 JCS 的局部 Z 才是转轴：绕 X / Y / 斜轴驱动 60° 必须量到 60°，不能拿世界 yaw 冒充。
const AXES = [
    { tag: 'x', axis: [1, 0, 0] },
    { tag: 'y', axis: [0, 1, 0] },
    { tag: 'diag', axis: [1, 1, 0] },
];
const qrot = (q, v) => {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    const tx = 2 * (y * v[2] - z * v[1]);
    const ty = 2 * (z * v[0] - x * v[2]);
    const tz = 2 * (x * v[1] - y * v[0]);
    return [
        v[0] + w * tx + (y * tz - z * ty),
        v[1] + w * ty + (z * tx - x * tz),
        v[2] + w * tz + (x * ty - y * tx),
    ];
};
for (const { tag, axis } of AXES) {
    const docName = 'fc_assembly_e2e_axis_' + tag;
    const cr = await rpcCall('create_document', [docName], { timeoutMs: 20000 });
    const doc = String(resOf(cr).document_name);
    if (!doc) {
        console.log('E2E_ASSEMBLY_FAIL: create_document axis ' + tag + ' 失败 ' + JSON.stringify(cr).slice(0, 200));
        process.exit(1);
    }
    const buildAxis = [
        'import FreeCAD as App',
        'doc = App.getDocument(' + JSON.stringify(doc) + ')',
        'b1 = doc.addObject("Part::Box", "Box1"); b1.Length = 40; b1.Width = 40; b1.Height = 10',
        'b2 = doc.addObject("Part::Box", "Box2"); b2.Length = 20; b2.Width = 10; b2.Height = 10; b2.Placement.Base = App.Vector(10, 15, 0)',
        'doc.recompute()',
        'print("BOXES_READY")',
    ].join('\n');
    const buildAxisR = await rpcCall('execute_code', [buildAxis, null, false], { timeoutMs: 60000 });
    expect('C.build.' + tag, buildAxisR.ok, JSON.stringify(buildAxisR).slice(0, 200));
    r = await call({ action: 'create', doc_name: doc, assembly: 'Asm' });
    expect('C.create.' + tag, r.ok === true && resOf(r).created === true);
    for (const p of ['Box1', 'Box2']) {
        r = await call({ action: 'add_part', doc_name: doc, source: p });
        expect('C.add_part.' + tag + '.' + p, r.ok === true, String(r.text).slice(0, 200));
    }
    r = await call({ action: 'ground', doc_name: doc, part1: 'Box1' });
    expect('C.ground.' + tag, r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 200));
    r = await call({ action: 'add_joint', doc_name: doc, joint: 'J1', type: 'Revolute', part1: 'Box1', part2: 'Box2',
        point1: [20, 20, 5], point2: [10, 5, 5], axis1: axis, axis2: axis });
    expect('C.add_joint.' + tag, r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 300));
    r = await call({ action: 'drive', doc_name: doc, joint: 'J1', value: 60 });
    const resAxis = resOf(r);
    const compAxis = (resAxis.components || []).find((c) => c.name === 'Box2') || {};
    expect('C.drive.' + tag, r.ok === true && resAxis.solve === 0 && resAxis.drive_mismatch !== true &&
        Math.abs(Number(resAxis.achieved) - 60) < 1e-3, String(r.text).slice(0, 300));
    const nrm = Math.hypot(axis[0], axis[1], axis[2]);
    const u = axis.map((v) => v / nrm);
    const aa = compAxis.axis_angle || {};
    expect('C.axis_angle.' + tag, Math.abs(Number(aa.angle_deg) - 60) < 1e-3 &&
        Array.isArray(aa.axis) && Math.abs(Number(aa.axis[0]) - u[0]) < 1e-3 &&
        Math.abs(Number(aa.axis[1]) - u[1]) < 1e-3 && Math.abs(Number(aa.axis[2]) - u[2]) < 1e-3,
        JSON.stringify(aa));
    const q = compAxis.quaternion || [];
    const s30 = Math.sin(Math.PI / 6);
    const c30 = Math.cos(Math.PI / 6);
    expect('C.quaternion.' + tag, Array.isArray(q) && q.length === 4 &&
        Math.abs(Number(q[0]) - s30 * u[0]) < 1e-3 && Math.abs(Number(q[1]) - s30 * u[1]) < 1e-3 &&
        Math.abs(Number(q[2]) - s30 * u[2]) < 1e-3 && Math.abs(Number(q[3]) - c30) < 1e-3,
        JSON.stringify(q));
    const rot = qrot([s30 * u[0], s30 * u[1], s30 * u[2], c30], [-10, -5, -5]);
    const exp = [20 + rot[0], 20 + rot[1], 5 + rot[2]];
    expect('C.pos.' + tag, Array.isArray(compAxis.pos) &&
        Math.abs(Number(compAxis.pos[0]) - exp[0]) < 1e-2 && Math.abs(Number(compAxis.pos[1]) - exp[1]) < 1e-2 &&
        Math.abs(Number(compAxis.pos[2]) - exp[2]) < 1e-2,
        'got=' + JSON.stringify(compAxis.pos) + ' expect=' + JSON.stringify(exp));
}

// ─────────────────────────── D) 其余 7 种关节 smoke（v2.8.0）───────────────────────────
// 每种关节：独立文档 + Box1（原点，grounded）+ Box2（(40,0,0)）+ 显式 JCS（point [0,0,10]，axis2 按类型）→
// solve 0 + 几何不变量（JCS 全局帧 g = part_global ⊕ plc，从回执 components 的 pos / quaternion 计算）。
const qmul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
// R((0,0,1) → a2) 的四元数（与 Python 端 App.Rotation(z, axis2) 同语义：最短弧旋转）
const rotZtoQuat = (a2) => {
    const n = Math.hypot(a2[0], a2[1], a2[2]);
    const b = [a2[0] / n, a2[1] / n, a2[2] / n];
    const dt = b[2]; // z·b
    if (dt > 0.9999999) return [0, 0, 0, 1];
    if (dt < -0.9999999) return [0, 1, 0, 0]; // 180°：轴 z×x = (0,1,0)
    const axis = [-b[1], b[0], 0]; // z×b
    const al = Math.hypot(axis[0], axis[1], axis[2]);
    const u = [axis[0] / al, axis[1] / al, axis[2] / al];
    const ang = Math.acos(Math.max(-1, Math.min(1, dt)));
    const s = Math.sin(ang / 2);
    return [u[0] * s, u[1] * s, u[2] * s, Math.cos(ang / 2)];
};
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vnorm = (a) => Math.hypot(a[0], a[1], a[2]);
const JSMOKE = [
    { type: 'Fixed', a2: [0, 0, 1], value: null, inv: 'coincident' },
    { type: 'Cylindrical', a2: [1, 0, 0], value: null, inv: 'collinear' },
    { type: 'Ball', a2: [0, 0, 1], value: null, inv: 'origin_coincident' },
    { type: 'Distance', a2: [0, 0, 1], value: 30, inv: 'plane_distance' },
    { type: 'Angle', a2: [1, 0, 0], value: 45, inv: 'axis_angle' },
    { type: 'Perpendicular', a2: [1, 0, 1], value: null, inv: 'perp' },
    { type: 'Parallel', a2: [1, 0, 1], value: null, inv: 'parallel' },
];
const PLC_BASE = [0, 0, 10];
for (const js of JSMOKE) {
    const tag = js.type.toLowerCase();
    const docName = 'fc_assembly_e2e_jsmoke_' + tag;
    const cr = await rpcCall('create_document', [docName], { timeoutMs: 20000 });
    const doc = String(resOf(cr).document_name);
    if (!doc) {
        console.log('E2E_ASSEMBLY_FAIL: create_document jsmoke ' + tag + ' 失败 ' + JSON.stringify(cr).slice(0, 200));
        process.exit(1);
    }
    const buildJs = [
        'import FreeCAD as App',
        'doc = App.getDocument(' + JSON.stringify(doc) + ')',
        'b1 = doc.addObject("Part::Box", "Box1"); b1.Length = 20; b1.Width = 20; b1.Height = 20',
        'b2 = doc.addObject("Part::Box", "Box2"); b2.Length = 20; b2.Width = 20; b2.Height = 20; b2.Placement.Base = App.Vector(40, 0, 0)',
        'doc.recompute()',
        'print("BOXES_READY")',
    ].join('\n');
    const buildJsR = await rpcCall('execute_code', [buildJs, null, false], { timeoutMs: 60000 });
    expect('D.build.' + tag, buildJsR.ok, JSON.stringify(buildJsR).slice(0, 200));
    r = await call({ action: 'create', doc_name: doc, assembly: 'Asm' });
    expect('D.create.' + tag, r.ok === true && resOf(r).created === true);
    for (const p of ['Box1', 'Box2']) {
        r = await call({ action: 'add_part', doc_name: doc, source: p });
        expect('D.add_part.' + tag + '.' + p, r.ok === true, String(r.text).slice(0, 200));
    }
    r = await call({ action: 'ground', doc_name: doc, part1: 'Box1' });
    expect('D.ground.' + tag, r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 200));
    const jArgs = {
        action: 'add_joint', doc_name: doc, joint: 'J1', type: js.type,
        part1: 'Box1', part2: 'Box2', point1: PLC_BASE, point2: PLC_BASE, axis2: js.a2,
    };
    if (js.value !== null)
        jArgs.value = js.value;
    r = await call(jArgs);
    expect('D.add_joint.' + tag, r.ok === true && resOf(r).solve === 0, String(r.text).slice(0, 300));
    // 几何不变量：JCS 全局帧 g = part_global ⊕ plc（plc1 = identity 旋转 @ [0,0,10]；plc2 = R(z→a2) @ [0,0,10]）
    const resD = resOf(r);
    const c1 = (resD.components || []).find((c) => c.name === 'Box1') || {};
    const c2 = (resD.components || []).find((c) => c.name === 'Box2') || {};
    const q1 = c1.quaternion || [0, 0, 0, 1];
    const q2 = c2.quaternion || [0, 0, 0, 1];
    const plcQ1 = [0, 0, 0, 1];
    const plcQ2 = rotZtoQuat(js.a2);
    const rp1 = qrot(q1, PLC_BASE);
    const rp2 = qrot(q2, PLC_BASE);
    const gp1 = [Number(c1.pos[0]) + rp1[0], Number(c1.pos[1]) + rp1[1], Number(c1.pos[2]) + rp1[2]];
    const gp2 = [Number(c2.pos[0]) + rp2[0], Number(c2.pos[1]) + rp2[1], Number(c2.pos[2]) + rp2[2]];
    const gr1 = qmul(q1, plcQ1);
    const gr2 = qmul(q2, plcQ2);
    const z1 = qrot(gr1, [0, 0, 1]);
    const z2 = qrot(gr2, [0, 0, 1]);
    const d = [gp2[0] - gp1[0], gp2[1] - gp1[1], gp2[2] - gp1[2]];
    const det = (k, v) => expect('D.inv.' + tag + '.' + k, Math.abs(v) < 1e-3, k + '=' + String(v));
    if (js.inv === 'coincident') {
        det('pos_gap', vnorm(d));
        const qrel = qmul(qconj(gr1), gr2);
        const angRad = 2 * Math.atan2(Math.hypot(qrel[0], qrel[1], qrel[2]), Math.abs(qrel[3]));
        det('rot_gap_rad', angRad);
    }
    else if (js.inv === 'collinear') {
        det('axes_parallel', vnorm(vcross(z1, z2)));
        det('origin_on_axis', vnorm(vcross(d, z1)));
    }
    else if (js.inv === 'origin_coincident') {
        det('pos_gap', vnorm(d));
    }
    else if (js.inv === 'plane_distance') {
        det('axes_parallel', vnorm(vcross(z1, z2)));
        det('plane_gap', Math.abs(vdot(d, z1) - js.value));
    }
    else if (js.inv === 'axis_angle') {
        const cc = Math.max(-1, Math.min(1, vdot(z1, z2)));
        const angDeg = (Math.acos(cc) * 180) / Math.PI;
        expect('D.inv.' + tag + '.axis_angle', Math.abs(angDeg - js.value) < 0.05, 'angle=' + String(angDeg) + ' expect=' + String(js.value));
    }
    else if (js.inv === 'perp') {
        det('dot', Math.abs(vdot(z1, z2)));
    }
    else if (js.inv === 'parallel') {
        det('axes_parallel', vnorm(vcross(z1, z2)));
    }
}

// 收尾：关掉本测试的两个文档
const cleanEnd = await rpcCall('execute_code', [cleanupPy, null, false], { timeoutMs: 30000 });
say('cleanup_end', cleanEnd.ok ? 'ok' : String(cleanEnd.error));

console.log(report.join('\n'));
if (failures.length) {
    console.log('E2E_ASSEMBLY_FAIL（' + String(failures.length) + ' 条断言失败）');
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('E2E_ASSEMBLY_DONE');
process.exit(0);
