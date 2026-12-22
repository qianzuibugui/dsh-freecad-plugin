/**
 * 外壳生成 e2e（v2.3.0）：真 FreeCAD + addon RPC，走 fc_enclosure 工具层（createToolSpecs → execute）。
 *
 * A) rpi4b 预设 + snap 闭合：一次调用出盒 + 卡扣，五关判据全过（ENCLOSURE_PASS）；
 *    Base / Lid 实体确实进文档；holes 实测孔距 58×49；snap 抬盖测试咬合；mesh 水密。
 * B) dry_run：临时副本执行并回滚（reverted），原文档零残留。
 * C) press 闭合：压合定位唇，判据全过（press 重叠 ≈ 0）。
 * D) rpi5 预设 + snap：五关判据全过；腔高 27 → 外形 90.8×61.8×29.4；实际接口包络 z=[8.5,25.4]；
 *    实体探针确认开孔真的落在官方 STEP 量出的位置（front USB-C 11.2 / HDMI 25.8,39.2；
 *    right eth 10.2 / usb_stack 29.05,47.0），且 rpi4b 的 USB/ETH 确实在 right 边（右手性修正）；
 *    v2.6.0 加实际孔高 / 双卡扣 / 指槽 / 外圆角 / 接缝倒角探针。
 * E) zero2w 预设 + snap：五关判据全过；腔高 16 → 外形 70.8×35.8×18.4；实际接口包络 z=[8.6,13.0]；
 *    实体探针确认三个接口（mini HDMI 12.4、micro USB 41.4 / 54.0）都在 front 长边，其余三面墙实心；
 *    v2.6.0 加实际孔高（micro USB 顶部实心、mini HDMI 同高仍通）/ 双卡扣 / 指槽 / 外圆角 / 接缝倒角探针。
 *
 * 跑法：node tests/e2e-enclosure.mjs   （需要 FreeCAD 已启动 + addon RPC 9875）
 * 任何断言失败 exit 1。
 */
import { rpcCall } from '../lib/rpc.js';
import { createToolSpecs, __internals } from '../lib/tool-specs.js';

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
const encSpec = specs.find((s) => s.spec.name === 'fc_enclosure');
if (!encSpec) {
    console.log('E2E_ENCLOSURE_FAIL: fc_enclosure 未注册');
    process.exit(1);
}
const enc = encSpec.spec;
const resOf = (r) => (r && r.result && typeof r.result === 'object' ? r.result : {});
const call = async (args) => {
    const r = await enc.execute(args, {});
    say('closure=' + (args.closure ?? 'snap') + (args.dry_run ? '(dry)' : '') + (args.doc_name ? '@' + args.doc_name : ''),
        { ok: r.ok, code: r.code, all_pass: resOf(r).all_pass });
    return r;
};

// 在线探测：FreeCAD 不在线 → 打 E2E_SKIP 行 + exit 0；DSH_E2E_REQUIRE_ONLINE=1 → 保持原 FAIL 行为。
const ping = await rpcCall('ping', [], { timeoutMs: 8000 });
if (!ping.ok) {
    if (String(process.env.DSH_E2E_REQUIRE_ONLINE || '') === '1') {
        console.log('E2E_ENCLOSURE_FAIL: ping 失败 — ' + String(ping.error));
        process.exit(1);
    }
    console.log('E2E_SKIP: e2e-enclosure — FreeCAD RPC 不在线（' + String(ping.error) + '）——跳过；需要在线执行请置 DSH_E2E_REQUIRE_ONLINE=1');
    process.exit(0);
}

const cleanupPy =
    'import FreeCAD as App\n' +
    'for n in list(App.listDocuments()):\n' +
    '    if n.startswith("fc_enclosure_e2e"):\n' +
    '        App.closeDocument(n)\n' +
    'print("cleaned")';
await rpcCall('execute_code', [cleanupPy, null, false], { timeoutMs: 30000 });

// ─────────────────────────── A) rpi4b + snap ───────────────────────────
const crA = await rpcCall('create_document', ['fc_enclosure_e2e_a'], { timeoutMs: 20000 });
const docA = String(resOf(crA).document_name);
if (!docA) {
    console.log('E2E_ENCLOSURE_FAIL: create_document A 失败 ' + JSON.stringify(crA).slice(0, 300));
    process.exit(1);
}

let r = await call({ board: 'rpi4b', closure: 'snap', doc_name: docA });
expect('A.ok', r.ok === true && r.code === 'ENCLOSURE_PASS', String(r.text).slice(0, 400));
const res = resOf(r);
expect('A.all_pass', res.all_pass === true, JSON.stringify(res.criteria ?? {}).slice(0, 300));
const crit = res.criteria || {};
expect('A.fit', (crit.fit || {}).pass === true, JSON.stringify(crit.fit));
expect('A.holes', (crit.holes || {}).pass === true &&
    Math.abs(Number((crit.holes.measured || {}).pitch_x) - 58) < 0.05 &&
    Math.abs(Number((crit.holes.measured || {}).pitch_y) - 49) < 0.05, JSON.stringify(crit.holes));
expect('A.snap', (crit.snap || {}).pass === true && (crit.snap || {}).engaged === true &&
    Number((crit.snap || {}).engage_overlap_mm3) > 0, JSON.stringify(crit.snap));
expect('A.audit', (crit.audit || {}).pass === true, JSON.stringify(crit.audit));
expect('A.mesh', (crit.mesh || {}).pass === true && (crit.mesh.base || {}).solid === true, JSON.stringify(crit.mesh));
expect('A.holes.n', Number((crit.holes.measured || {}).n) === 4, JSON.stringify(crit.holes.measured));
expect('A.snap.per_side', crit.snap.all_sides_engaged === true && crit.snap.per_side &&
    crit.snap.per_side.left.engaged === true && crit.snap.per_side.right.engaged === true,
    JSON.stringify(crit.snap.per_side));
expect('A.fit.geometry', Number(crit.fit.z_clearance_mm) > 0 && Number(crit.fit.interference_mm3) <= 1e-6 &&
    Number(crit.fit.clearance_envelope_mm3) <= 1e-6 && Array.isArray(crit.fit.gaps) === false &&
    crit.fit.gaps.left >= 0.49 && crit.fit.gaps.right >= 0.49 && crit.fit.gaps.front >= 0.49 && crit.fit.gaps.back >= 0.49,
    JSON.stringify(crit.fit));
expect('A.volumes', Number((res.base || {}).volume) > 0 && Number((res.lid || {}).volume) > 0,
    JSON.stringify({ base: res.base, lid: res.lid }));

// Base / Lid 实体确实进了文档
const objsPy =
    'import FreeCAD as App\n' +
    'doc = App.getDocument(' + JSON.stringify(docA) + ')\n' +
    'names = sorted(o.Name for o in doc.Objects if o.TypeId == "Part::Feature")\n' +
    'print("OBJS:" + ",".join(names))';
const objsR = await rpcCall('execute_code', [objsPy, null, false], { timeoutMs: 30000 });
const objsTxt = String(objsR.result?.message ?? '') + '\n' + String(objsR.result?.output ?? '');
const objIdx = objsTxt.indexOf('OBJS:');
const objNames = objIdx >= 0 ? objsTxt.slice(objIdx + 5).split('\n')[0].split(',').filter(Boolean) : [];
expect('A.objects', objsR.ok === true && objNames.includes('Base') && objNames.includes('Lid'),
    'ok=' + objsR.ok + ' names=[' + objNames.join(',') + '] raw=' + objsTxt.slice(0, 160));

// ─────────── A-neg) 判据负向 e2e：把真实几何弄坏，五关必须变红（v2.6.1）───────────
const negPy = [
    'import FreeCAD as App, Part, json',
    'from FreeCAD import Vector',
    'doc = App.getDocument(' + JSON.stringify(docA) + ')',
    'b = doc.getObject("Base").Shape',
    'l = doc.getObject("Lid").Shape',
    'info = _enc_result["dims"]',
    'out_z = floor + cav_z',
    'def _neg_pass(c):',
    '    return all(x["pass"] for x in c.values())',
    'l_self = Part.makeCompound([l, Part.makeBox(6.0, 6.0, 6.0, Vector(20.0, 20.0, out_z))])',
    'c1 = _enc_criteria(b, l_self, info)',
    'print("NEG1 " + json.dumps({"mesh": c1["mesh"]["pass"], "self_int": bool(c1["mesh"]["base"]["self_int"] or c1["mesh"]["lid"]["self_int"]), "all_pass": _neg_pass(c1), "fit": c1["fit"]["pass"], "holes": c1["holes"]["pass"], "snap": c1["snap"]["pass"], "audit": c1["audit"]["pass"]}))',
    'hx, hy = _enc_holes_bl()[0]',
    'gx = wall + clearance + hx; gy = wall + clearance + hy',
    'fill = Part.makeCylinder(pilot_dia / 2.0 + 0.2, standoff_h + (floor - 1.0), Vector(gx, gy, 1.0))',
    'b_hole = b.fuse(fill)',
    'c2 = _enc_criteria(b_hole, l, info)',
    'print("NEG2 " + json.dumps({"holes": c2["holes"]["pass"], "n": c2["holes"]["measured"]["n"], "pitch_x": c2["holes"]["measured"]["pitch_x"], "pitch_y": c2["holes"]["measured"]["pitch_y"], "all_pass": _neg_pass(c2), "fit": c2["fit"]["pass"], "audit": c2["audit"]["pass"], "mesh": c2["mesh"]["pass"]}))',
    'ly = wall + clearance + board_h / 2.0',
    'sz0, sz1 = _enc_snap_band()',
    'cutbox = Part.makeBox(6.0, 20.0, out_z - sz0 - 0.1, Vector(0.0, ly - 10.0, sz0))',
    'l_side = l.cut(cutbox)',
    'c3 = _enc_criteria(b, l_side, info)',
    'print("NEG3 " + json.dumps({"snap": c3["snap"]["pass"], "per_side": c3["snap"]["per_side"], "engaged_sides": c3["snap"]["engaged_sides"], "all_pass": _neg_pass(c3), "fit": c3["fit"]["pass"], "audit": c3["audit"]["pass"], "mesh": c3["mesh"]["pass"]}))',
].join('\n');
const negR = await rpcCall('execute_code', [negPy, null, false], { timeoutMs: 120000 });
const negTxt = String(negR.result?.message ?? '') + '\n' + String(negR.result?.output ?? '');
const neg = {};
for (const m of negTxt.matchAll(/NEG([123]) (\{[^\r\n]*\})/g))
    neg[m[1]] = JSON.parse(m[2]);
const negVerdict = (n) => __internals.enclosureVerdict({
    criteria: {
        fit: { pass: n.fit }, holes: { pass: n.holes }, snap: { pass: n.snap },
        audit: { pass: n.audit }, mesh: { pass: n.mesh },
    },
    all_pass: n.all_pass,
}).code;
expect('A-neg1.self_intersection', neg[1] && neg[1].mesh === false && neg[1].self_int === true &&
    neg[1].fit === true && neg[1].holes === true && neg[1].snap === true && neg[1].audit === true &&
    neg[1].all_pass === false, JSON.stringify(neg[1]) + ' raw=' + negTxt.slice(0, 200));
expect('A-neg1.code', neg[1] && negVerdict(neg[1]) === 'ENCLOSURE_MESH_FAILED', neg[1] && negVerdict(neg[1]));
expect('A-neg2.missing_hole', neg[2] && neg[2].holes === false && neg[2].n === 3 &&
    neg[2].pitch_x === 58 && neg[2].pitch_y === 49 && neg[2].all_pass === false &&
    neg[2].fit === true && neg[2].audit === true && neg[2].mesh === true,
    JSON.stringify(neg[2]) + ' raw=' + negTxt.slice(0, 200));
expect('A-neg2.code', neg[2] && negVerdict(neg[2]) === 'ENCLOSURE_FIT_FAILED', neg[2] && negVerdict(neg[2]));
expect('A-neg3.one_side_snap', neg[3] && neg[3].snap === false && neg[3].per_side &&
    neg[3].per_side.left.engaged === false && neg[3].per_side.right.engaged === true &&
    Array.isArray(neg[3].engaged_sides) && neg[3].engaged_sides.length === 1 &&
    neg[3].engaged_sides[0] === 'right' && neg[3].all_pass === false &&
    neg[3].fit === true && neg[3].audit === true && neg[3].mesh === true,
    JSON.stringify(neg[3]) + ' raw=' + negTxt.slice(0, 200));
expect('A-neg3.code', neg[3] && negVerdict(neg[3]) === 'SNAP_NOT_ENGAGED', neg[3] && negVerdict(neg[3]));

// 重复调用：已有 Base / Lid → 新名字 + note，回执要带实际对象名
r = await call({ board: 'rpi4b', closure: 'snap', doc_name: docA });
const rep = resOf(r);
expect('A.repeat.ok', r.ok === true && rep.code === undefined && rep.base && rep.lid, String(r.text).slice(0, 200));
expect('A.repeat.names', rep.base && rep.base.name === 'Base001' && rep.lid && rep.lid.name === 'Lid001' &&
    typeof rep.note === 'string' && rep.note.includes('Base001'), JSON.stringify({ base: rep.base && rep.base.name, lid: rep.lid && rep.lid.name, note: rep.note }));
const cntPy =
    'import FreeCAD as App\n' +
    'doc = App.getDocument(' + JSON.stringify(docA) + ')\n' +
    'print("N:" + str(len([o for o in doc.Objects if o.TypeId == "Part::Feature"])))';
const cntR = await rpcCall('execute_code', [cntPy, null, false], { timeoutMs: 30000 });
const cntTxt = String(cntR.result?.message ?? '') + '\n' + String(cntR.result?.output ?? '');
const cntIdx = cntTxt.indexOf('N:');
const cntN = cntIdx >= 0 ? Number(cntTxt.slice(cntIdx + 2).split('\n')[0]) : -1;
expect('A.repeat.objects', cntN === 4, 'Part::Feature count = ' + cntN + ' raw=' + cntTxt.slice(0, 120));

// 板超高（press，cav_z 只有 5）→ FIT_FAILED，并且事务回滚、不留对象
const crT = await rpcCall('create_document', ['fc_enclosure_e2e_tall'], { timeoutMs: 20000 });
const docT = String(resOf(crT).document_name);
r = await call({ board: 'rpi4b', closure: 'press', cav_z: 5, doc_name: docT });
expect('A-tall.code', r.ok === false && r.code === 'ENCLOSURE_FIT_FAILED' &&
    resOf(r).criteria && resOf(r).criteria.fit.pass === false &&
    Number(resOf(r).criteria.fit.z_clearance_mm) < 0, String(r.text).slice(0, 300));
expect('A-tall.rolled_back', resOf(r).rolled_back === true, JSON.stringify(resOf(r)).slice(0, 200));
const tallCntPy =
    'import FreeCAD as App\n' +
    'doc = App.getDocument(' + JSON.stringify(docT) + ')\n' +
    'print("N:" + str(len(doc.Objects)))';
const tallCntR = await rpcCall('execute_code', [tallCntPy, null, false], { timeoutMs: 30000 });
const tallCntTxt = String(tallCntR.result?.message ?? '') + '\n' + String(tallCntR.result?.output ?? '');
const tallIdx = tallCntTxt.indexOf('N:');
const tallN = tallIdx >= 0 ? Number(tallCntTxt.slice(tallIdx + 2).split('\n')[0]) : -1;
expect('A-tall.no_residual', tallN === 0, 'object count = ' + tallN + ' raw=' + tallCntTxt.slice(0, 120));

// ─────────────────────────── B) dry_run 回滚（零残留）───────────────────────────
const crB = await rpcCall('create_document', ['fc_enclosure_e2e_dry'], { timeoutMs: 20000 });
const docB = String(resOf(crB).document_name);
r = await call({ board: 'rpi4b', closure: 'snap', doc_name: docB, dry_run: true, timeout: 240 });
expect('B.dry_run', r.ok === true && resOf(r).dry_run === true && resOf(r).reverted === true, String(r.text).slice(0, 300));
const dryObjsPy =
    'import FreeCAD as App\n' +
    'doc = App.getDocument(' + JSON.stringify(docB) + ')\n' +
    'print("N:" + str(len([o for o in doc.Objects if o.TypeId == "Part::Feature"])))';
const dryObjsR = await rpcCall('execute_code', [dryObjsPy, null, false], { timeoutMs: 30000 });
const dryTxt = String(dryObjsR.result?.message ?? '') + '\n' + String(dryObjsR.result?.output ?? '');
const nIdx = dryTxt.indexOf('N:');
const dryN = nIdx >= 0 ? Number(dryTxt.slice(nIdx + 2).split('\n')[0]) : -1;
expect('B.no_residual', dryN === 0, 'Part::Feature count = ' + dryN + ' raw=' + dryTxt.slice(0, 120));

// ─────────────────────────── C) press 闭合 ───────────────────────────
r = await call({ board: 'rpi4b', closure: 'press', doc_name: docB });
expect('C.ok', r.ok === true && r.code === 'ENCLOSURE_PASS', String(r.text).slice(0, 400));
const critC = resOf(r).criteria || {};
expect('C.fit', (critC.fit || {}).pass === true, JSON.stringify(critC.fit));
expect('C.press', (critC.press || {}).pass === true && Number((critC.press || {}).overlap_mm3) <= 1e-6, JSON.stringify(critC.press));
expect('C.audit', (critC.audit || {}).pass === true, JSON.stringify(critC.audit));
expect('C.mesh', (critC.mesh || {}).pass === true, JSON.stringify(critC.mesh));

// ─────────────────────────── D) rpi5 + snap（官方 STEP 实测布局）───────────────────────────
const crD = await rpcCall('create_document', ['fc_enclosure_e2e_r5'], { timeoutMs: 20000 });
const docD = String(resOf(crD).document_name);
r = await call({ board: 'rpi5', closure: 'snap', doc_name: docD });
expect('D.ok', r.ok === true && r.code === 'ENCLOSURE_PASS', String(r.text).slice(0, 400));
const resD = resOf(r);
const critD = resD.criteria || {};
expect('D.fit', (critD.fit || {}).pass === true, JSON.stringify(critD.fit));
expect('D.holes', (critD.holes || {}).pass === true &&
    Math.abs(Number((critD.holes.measured || {}).pitch_x) - 58) < 0.05 &&
    Math.abs(Number((critD.holes.measured || {}).pitch_y) - 49) < 0.05, JSON.stringify(critD.holes));
expect('D.snap', (critD.snap || {}).pass === true && (critD.snap || {}).engaged === true &&
    Number((critD.snap || {}).engage_overlap_mm3) > 0, JSON.stringify(critD.snap));
expect('D.audit', (critD.audit || {}).pass === true, JSON.stringify(critD.audit));
expect('D.mesh', (critD.mesh || {}).pass === true, JSON.stringify(critD.mesh));
const dimsD = resD.dims || {};
expect('D.dims', Array.isArray(dimsD.out) && Math.abs(dimsD.out[0] - 90.8) < 0.05 &&
    Math.abs(dimsD.out[1] - 61.8) < 0.05 && Math.abs(dimsD.out[2] - 29.4) < 0.05, JSON.stringify(dimsD.out));
expect('D.band', Array.isArray(dimsD.port_band) &&
    Math.abs(dimsD.port_band[0] - 8.5) < 0.05 && Math.abs(dimsD.port_band[1] - 25.4) < 0.05,
    JSON.stringify(dimsD.port_band));
const styleD = dimsD.style || {};
const snapD = dimsD.snap || {};
expect('D.snap_two_sides', snapD.count === 2 && Array.isArray(snapD.sides) &&
    snapD.sides.includes('left') && snapD.sides.includes('right'), JSON.stringify(snapD));
expect('D.notch', styleD.finger_notch && styleD.finger_notch.side === 'back', JSON.stringify(styleD.finger_notch));
expect('D.style', styleD.corner_radius === 2.4 && styleD.seam_chamfer === 0.5 &&
    styleD.port_clearance === 0.4 && styleD.port_fillet === 0.8 && styleD.port_chamfer === 0.4, JSON.stringify(styleD));
const portsD = Array.isArray(dimsD.ports) ? dimsD.ports : [];
const byTypeD = (t) => portsD.find((p) => p.type === t) || {};
const usbcD = byTypeD('usbc'); const hdmiD = byTypeD('hdmi'); const usbStackD = byTypeD('usb_stack');
expect('D.port_heights', portsD.length === 6 &&
    Math.abs((usbcD.z || [])[1] - 12.9) < 0.05 && Math.abs((hdmiD.z || [])[1] - 14.4) < 0.05 &&
    Math.abs((usbStackD.z || [])[1] - 25.4) < 0.05, JSON.stringify(portsD));

// 实体探针：点是否在 Base 实体里（True=实心；False=被开孔/内腔挖掉）
const probePy = [
    'import FreeCAD as App',
    'from FreeCAD import Vector',
    'b = App.getDocument(' + JSON.stringify(docD) + ').getObject("Base").Shape',
    'pts = [',
    ' ("front_usbc", 14.1, 1.2, 10.7), ("front_hdmi1", 28.7, 1.2, 11.45), ("front_hdmi2", 42.1, 1.2, 11.45),',
    ' ("right_eth", 89.6, 13.1, 15.7), ("right_usb3", 89.6, 31.95, 16.95), ("right_usb2", 89.6, 49.9, 16.95),',
    ' ("wall_solid", 72.9, 1.2, 15.0), ("band_above", 14.1, 1.2, 26.0), ("band_below", 14.1, 1.2, 5.0),',
    ' ("cavity", 45.4, 30.9, 15.0),',
    ' ("front_usbc_above", 14.1, 1.2, 13.5), ("front_hdmi_above", 28.7, 1.2, 14.8),',
    ' ("right_eth_open_at_13_5", 89.6, 13.1, 13.5), ("right_eth_above", 89.6, 13.1, 23.5),',
    ' ("right_usb3_above", 89.6, 31.95, 25.6),',
    ' ("corner_removed", 0.2, 0.2, 10.0), ("corner_material", 1.2, 1.2, 10.0),',
    ' ("seam_removed", 0.2, 30.9, 29.3), ("seam_material", 0.2, 30.9, 28.4),',
    ' ("notch_base", 45.4, 60.6, 29.0),',
    ']',
    'for nm, x, y, z in pts:',
    '    print("PROBE " + nm + " " + ("1" if b.isInside(Vector(x, y, z), 1e-6, True) else "0"))',
    'l = App.getDocument(' + JSON.stringify(docD) + ').getObject("Lid").Shape',
    'print("LPROBE notch_lid " + ("1" if l.isInside(Vector(45.4, 60.6, 29.8), 1e-6, True) else "0"))',
].join('\n');
const probeR = await rpcCall('execute_code', [probePy, null, false], { timeoutMs: 30000 });
const probeTxt = String(probeR.result?.message ?? '') + '\n' + String(probeR.result?.output ?? '');
const probe = {};
const lprobe = {};
for (const line of probeTxt.split(/\r?\n/)) {
    const m = /PROBE\s+(\S+)\s+([01])/.exec(line);
    if (m) probe[m[1]] = m[2] === '1';
    const lm = /LPROBE\s+(\S+)\s+([01])/.exec(line);
    if (lm) lprobe[lm[1]] = lm[2] === '1';
}
for (const k of ['front_usbc', 'front_hdmi1', 'front_hdmi2', 'right_eth', 'right_usb3', 'right_usb2', 'cavity',
    'right_eth_open_at_13_5', 'corner_removed', 'seam_removed', 'notch_base'])
    expect('D.probe.' + k, probe[k] === false, '期望被挖空，得到 ' + String(probe[k]) + ' raw=' + probeTxt.slice(0, 200));
for (const k of ['wall_solid', 'band_above', 'band_below', 'front_usbc_above', 'front_hdmi_above',
    'right_eth_above', 'right_usb3_above', 'corner_material', 'seam_material'])
    expect('D.probe.' + k, probe[k] === true, '期望实心，得到 ' + String(probe[k]) + ' raw=' + probeTxt.slice(0, 200));
expect('D.probe.notch_lid', lprobe.notch_lid === false, '顶盖指槽应被挖空，得到 ' + String(lprobe.notch_lid) + ' raw=' + probeTxt.slice(0, 200));

// rpi4b 右手性：eth 开孔在 right（x=89.6, y=2.9+45.75）而不是 left
const probe4Py = [
    'import FreeCAD as App',
    'from FreeCAD import Vector',
    'b = App.getDocument(' + JSON.stringify(docA) + ').getObject("Base").Shape',
    'print("P4R " + ("1" if b.isInside(Vector(89.6, 48.65, 15.0), 1e-6, True) else "0"))',
    'print("P4L " + ("1" if b.isInside(Vector(1.2, 48.65, 15.0), 1e-6, True) else "0"))',
].join('\n');
const probe4R = await rpcCall('execute_code', [probe4Py, null, false], { timeoutMs: 30000 });
const probe4Txt = String(probe4R.result?.message ?? '') + '\n' + String(probe4R.result?.output ?? '');
expect('D.rpi4b_right_eth_open', /P4R 0/.test(probe4Txt), 'right 墙 eth 位置应被挖空: ' + probe4Txt.slice(0, 200));
expect('D.rpi4b_left_wall_solid', /P4L 1/.test(probe4Txt), 'left 墙同位置应为实心（不再镜像）: ' + probe4Txt.slice(0, 200));

// ─────────────────────────── E) zero2w + snap（官方机械图 RP-008358-DS + STEP 实测）───────────────────────────
const crE = await rpcCall('create_document', ['fc_enclosure_e2e_z2w'], { timeoutMs: 20000 });
const docE = String(resOf(crE).document_name);
r = await call({ board: 'zero2w', closure: 'snap', doc_name: docE });
expect('E.ok', r.ok === true && r.code === 'ENCLOSURE_PASS', String(r.text).slice(0, 400));
const resE = resOf(r);
const critE = resE.criteria || {};
expect('E.fit', (critE.fit || {}).pass === true, JSON.stringify(critE.fit));
expect('E.holes', (critE.holes || {}).pass === true &&
    Math.abs(Number((critE.holes.measured || {}).pitch_x) - 58) < 0.05 &&
    Math.abs(Number((critE.holes.measured || {}).pitch_y) - 23) < 0.05, JSON.stringify(critE.holes));
expect('E.snap', (critE.snap || {}).pass === true && (critE.snap || {}).engaged === true &&
    Number((critE.snap || {}).engage_overlap_mm3) > 0, JSON.stringify(critE.snap));
expect('E.audit', (critE.audit || {}).pass === true, JSON.stringify(critE.audit));
expect('E.mesh', (critE.mesh || {}).pass === true, JSON.stringify(critE.mesh));
const dimsE = resE.dims || {};
expect('E.dims', Array.isArray(dimsE.out) && Math.abs(dimsE.out[0] - 70.8) < 0.05 &&
    Math.abs(dimsE.out[1] - 35.8) < 0.05 && Math.abs(dimsE.out[2] - 18.4) < 0.05, JSON.stringify(dimsE.out));
expect('E.band', Array.isArray(dimsE.port_band) &&
    Math.abs(dimsE.port_band[0] - 8.6) < 0.05 && Math.abs(dimsE.port_band[1] - 13.0) < 0.05,
    JSON.stringify(dimsE.port_band));
const styleE = dimsE.style || {};
const snapE = dimsE.snap || {};
expect('E.snap_two_sides', snapE.count === 2 && Array.isArray(snapE.sides) &&
    snapE.sides.includes('left') && snapE.sides.includes('right'), JSON.stringify(snapE));
expect('E.notch', styleE.finger_notch && styleE.finger_notch.side === 'back', JSON.stringify(styleE.finger_notch));
expect('E.style', styleE.corner_radius === 2.4 && styleE.seam_chamfer === 0.5 &&
    styleE.port_clearance === 0.4 && styleE.port_fillet === 0.8 && styleE.port_chamfer === 0.4, JSON.stringify(styleE));
const portsE = Array.isArray(dimsE.ports) ? dimsE.ports : [];
const miniHdmiE = portsE.find((p) => p.type === 'mini_hdmi') || {};
const microUsbE = portsE.find((p) => p.type === 'micro_usb') || {};
expect('E.port_heights', portsE.length === 3 &&
    Math.abs((miniHdmiE.z || [])[1] - 13.0) < 0.05 && Math.abs((microUsbE.z || [])[1] - 12.2) < 0.05,
    JSON.stringify(portsE));

// 实体探针：front 长边三个接口口被挖空（中心 x = bx0 2.9 + 12.4/41.4/54.0），其余墙 / 带外实心
const probeEPy = [
    'import FreeCAD as App',
    'from FreeCAD import Vector',
    'b = App.getDocument(' + JSON.stringify(docE) + ').getObject("Base").Shape',
    'pts = [',
    ' ("front_mini_hdmi", 15.3, 1.2, 9.0), ("front_micro_usb_otg", 44.3, 1.2, 9.0), ("front_micro_usb_pwr", 56.9, 1.2, 9.0),',
    ' ("front_wall_solid", 30.0, 1.2, 9.0), ("band_above", 15.3, 1.2, 13.5), ("band_below", 15.3, 1.2, 5.0),',
    ' ("cavity", 35.4, 17.9, 10.0), ("back_wall", 35.4, 34.6, 9.0), ("left_wall", 1.2, 17.9, 9.0), ("right_wall", 69.6, 17.9, 9.0),',
    ' ("front_mini_hdmi_high", 15.3, 1.2, 12.8), ("front_micro_usb_otg_high", 44.3, 1.2, 12.8), ("front_micro_usb_pwr_high", 56.9, 1.2, 12.8),',
    ' ("front_mini_hdmi_above", 15.3, 1.2, 13.2),',
    ' ("corner_removed", 0.2, 0.2, 10.0), ("corner_material", 1.2, 1.2, 10.0),',
    ' ("seam_removed", 0.2, 17.9, 18.3), ("seam_material", 0.2, 17.9, 17.4),',
    ' ("notch_base", 35.4, 34.6, 18.0),',
    ']',
    'for nm, x, y, z in pts:',
    '    print("PROBE " + nm + " " + ("1" if b.isInside(Vector(x, y, z), 1e-6, True) else "0"))',
    'l = App.getDocument(' + JSON.stringify(docE) + ').getObject("Lid").Shape',
    'print("LPROBE notch_lid " + ("1" if l.isInside(Vector(35.4, 34.6, 18.8), 1e-6, True) else "0"))',
].join('\n');
const probeER = await rpcCall('execute_code', [probeEPy, null, false], { timeoutMs: 30000 });
const probeETxt = String(probeER.result?.message ?? '') + '\n' + String(probeER.result?.output ?? '');
const probeE = {};
const lprobeE = {};
for (const line of probeETxt.split(/\r?\n/)) {
    const m = /PROBE\s+(\S+)\s+([01])/.exec(line);
    if (m) probeE[m[1]] = m[2] === '1';
    const lm = /LPROBE\s+(\S+)\s+([01])/.exec(line);
    if (lm) lprobeE[lm[1]] = lm[2] === '1';
}
for (const k of ['front_mini_hdmi', 'front_micro_usb_otg', 'front_micro_usb_pwr', 'cavity',
    'front_mini_hdmi_high', 'corner_removed', 'seam_removed', 'notch_base'])
    expect('E.probe.' + k, probeE[k] === false, '期望被挖空，得到 ' + String(probeE[k]) + ' raw=' + probeETxt.slice(0, 200));
for (const k of ['front_wall_solid', 'band_above', 'band_below', 'back_wall', 'left_wall', 'right_wall',
    'front_micro_usb_otg_high', 'front_micro_usb_pwr_high', 'front_mini_hdmi_above', 'corner_material', 'seam_material'])
    expect('E.probe.' + k, probeE[k] === true, '期望实心，得到 ' + String(probeE[k]) + ' raw=' + probeETxt.slice(0, 200));
expect('E.probe.notch_lid', lprobeE.notch_lid === false, '顶盖指槽应被挖空，得到 ' + String(lprobeE.notch_lid) + ' raw=' + probeETxt.slice(0, 200));

// ─────────── F) v2.7.0 host 参数校验：非法参数在进入 FreeCAD 之前被拦截 ───────────
const hostBad = [
    [{ board: 'rpi4b', wall: 0 }, 'wall'],
    [{ board: 'rpi4b', ports: { front: [['usbc', 2]] } }, '接口开窗越界'],
    [{ board: 'rpi4b', ports: { front: [['usbc', 10], ['hdmi', 13]] } }, '接口开窗重叠'],
    [{ board: 'rpi4b', snap_sides: 'left,diagonal' }, '不认识的卡扣边'],
    [{ board: 'rpi4b', cav_z: 12 }, 'snap_sides 与接口带冲突'],
];
for (const [args, needle] of hostBad) {
    const hr = await enc.execute(args, {});
    say('host_invalid_' + needle, { ok: hr.ok, code: hr.code });
    expect('F.host_invalid.' + needle, hr.ok === false && hr.code === 'INVALID_ARGS' &&
        String(hr.text).includes(needle), JSON.stringify(hr).slice(0, 300));
}

// 收尾：关掉本测试的文档
const cleanEnd = await rpcCall('execute_code', [cleanupPy, null, false], { timeoutMs: 30000 });
say('cleanup_end', cleanEnd.ok ? 'ok' : String(cleanEnd.error));

console.log(report.join('\n'));
if (failures.length) {
    console.log('E2E_ENCLOSURE_FAIL（' + String(failures.length) + ' 条断言失败）');
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('E2E_ENCLOSURE_DONE');
process.exit(0);
