/**
 * assemblyScript（v2.2.0 原生装配）/ enclosureScript（v2.3.0 外壳生成）断言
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

// ── scripts.js: assemblyScript（v2.2.0 原生装配）──
t('assembly: FC_ASSEMBLY_JSON / ERR 标记 + 默认 action status', () => {
    const s = assemblyScript({});
    assert.ok(s.includes('FC_ASSEMBLY_JSON'));
    assert.ok(s.includes('FC_ASSEMBLY_ERR'));
    assert.ok(s.includes('action = "status"'));
    assert.ok(s.includes('import JointObject'));
});
t('assembly: action / doc / assembly / joint / part 参数透传', () => {
    const s = assemblyScript({
        action: 'add_joint', docName: 'D', assemblyName: 'Asm', jointsName: 'JG',
        jointName: 'J1', jointType: 'Revolute', part1: 'Base', part2: 'Crank',
        point1: [10, 8, 4], point2: [0, 6, -4], axis1: [0, 0, 1], xaxis1: [1, 0, 0],
        ref1: 'Face6', ref2: 'Face1', value: 30,
    });
    for (const k of ['docname = "D"', 'assembly_name = "Asm"', 'joints_name = "JG"', 'joint_name = "J1"',
        'joint_type = "Revolute"', 'part1_name = "Base"', 'part2_name = "Crank"',
        'point1_spec = json.loads("[10,8,4]")', 'point2_spec = json.loads("[0,6,-4]")',
        'axis1_spec = json.loads("[0,0,1]")', 'xaxis1_spec = json.loads("[1,0,0]")',
        'ref1_spec = json.loads("\\"Face6\\"")', 'ref2_spec = json.loads("\\"Face1\\"")', 'value = 30'])
        assert.ok(s.includes(k), k);
});
t('assembly: JointObject 索引 + Detach + 显式 JCS + 默认 Face1 + 类型白名单', () => {
    const s = assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Fixed', part1: 'A', part2: 'B' });
    assert.ok(s.includes('JointObject.Joint(j, JointObject.JointTypes.index(jt))'));
    assert.ok(s.includes('j.Detach1 = True') && s.includes('j.Detach2 = True'));
    assert.ok(s.includes('j.Placement1 = plc1') && s.includes('j.Placement2 = plc2'));
    assert.ok(s.includes('j.Reference1 = (p1, subs1)') && s.includes('j.Reference2 = (p2, subs2)'));
    assert.ok(s.includes('return ["Face1"]'));
    assert.ok(s.includes('JOINT_TYPE_NAMES = ["Fixed", "Revolute", "Cylindrical", "Slider", "Ball", "Distance",'));
    assert.ok(s.includes('j.Distance = float(value)') && s.includes('j.Angle = float(value)'));
    assert.ok(s.includes('obj.Shape.getElement(s)'));
});
t('assembly: 引用补全为 (element, vertex) 两截 —— 消除重开文档时的 invalid-reference 警告', () => {
    const s = assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Revolute', part1: 'A', part2: 'B' });
    // 迁移脚本期望 ref[1][0] / ref[1][1] 两个子元素；只给 1 个会 IndexError
    assert.ok(s.includes('def _asm_ref_pair(obj, subs, local_point, what):'));
    assert.ok(s.includes('def _asm_nearest_vertex_name(obj, local_point):'));
    // 局部 JCS 点 → 全局（obj.Shape 顶点含 Placement），否则最近顶点算错
    assert.ok(s.includes('gp = obj.Placement.multVec(local_point)'));
    assert.ok(s.includes('"Vertex" + str(i + 1)'));
    // 分支：>=2 子元素取前两个；Vertex 元素 vtx=elt；face 元素补最近顶点
    assert.ok(s.includes('if len(subs) >= 2:'));
    assert.ok(s.includes('return [subs[0], subs[1]]'));
    assert.ok(s.includes('if elt.startswith("Vertex"):'));
    assert.ok(s.includes('return [elt, elt]'));
    assert.ok(s.includes('vn = _asm_nearest_vertex_name(obj, local_point)'));
    // add_joint 用 plc.Base（局部 JCS 点）驱动补全，且先算 plc 再算 subs
    assert.ok(s.includes('_asm_ref_pair(p1, _asm_ref_list(ref1_spec, p1, "ref1"), plc1.Base, "ref1")'));
    assert.ok(s.includes('_asm_ref_pair(p2, _asm_ref_list(ref2_spec, p2, "ref2"), plc2.Base, "ref2")'));
    const iPc = s.indexOf('plc1 = _asm_jcs(');
    const iSub = s.indexOf('subs1 = _asm_ref_pair(');
    assert.ok(iPc > -1 && iSub > iPc, 'plc 必须先于 subs 计算（subs 依赖 plc.Base）');
});
t('assembly: drive 保存基态（动态属性）+ Fixed + 绕/沿 JCS 自身 Z 驱动 + 目标位形', () => {
    const s = assemblyScript({ action: 'drive', jointName: 'J1', value: 60 });
    for (const k of ['FCAsmBaseType', 'FCAsmDriveSide', 'FCAsmBasePlacement', 'FCAsmDriveValue',
        'j.JointType = "Fixed"', 'App.Rotation(App.Vector(0, 0, 1), sgn * v)',
        'App.Placement(App.Vector(0, 0, sgn * v), App.Rotation())',
        'moving.Placement = g_other.multiply(newplc.inverse())',
        'j.addProperty(pt, pn, "FC Assembly", "fc_assembly drive state")',
        'asm.isPartGrounded(j.Reference1[0])', '_asm_value'])
        assert.ok(s.includes(k), k);
});
t('assembly: drive 角度回绕 —— Revolute yaw 按模 360 比较（195° 读回 −165° 不算失败）', () => {
    const s = assemblyScript({ action: 'drive', jointName: 'J1', value: 195 });
    assert.ok(s.includes('def _asm_err(got, v, bt):'));
    assert.ok(s.includes('return ((got - v + 180.0) % 360.0) - 180.0'));
    assert.ok(s.includes('if rc == 0 and abs(_asm_err(got, v, bt)) > 1e-3:'));
    assert.ok(s.includes('"achieved": round(v + err, 4)'));
    assert.ok(s.includes('if abs(err) > 1e-3:'));
    assert.ok(s.includes('return got - v'));
});
t('assembly v2.6.1: Revolute 转角按关节 JCS 局部 Z 量（四元数），components 带 quaternion / axis_angle', () => {
    const s = assemblyScript({ action: 'drive', jointName: 'J1', value: 60 });
    assert.ok(s.includes('q = rel.Q'), '应读相对旋转的四元数');
    assert.ok(s.includes('2.0 * math.atan2(q[2], q[3])'), '应按局部 Z 的四元数分量算有符号转角');
    assert.equal(s.includes('rel.getYawPitchRoll()[0]'), false, '不应再用世界 yaw 量转角');
    assert.ok(s.includes('info["quaternion"]'));
    assert.ok(s.includes('info["axis_angle"]'));
    assert.ok(s.includes('"angle_deg"'));
    assert.ok(s.includes('info["yaw"]'), 'yaw 保留兼容');
});
t('assembly: heal 重开后 ViewObject.Proxy 损坏 + 无 ground 提示 + solve 码', () => {
    const s = assemblyScript({ action: 'solve' });
    assert.ok(s.includes('redrawJointPlacements'));
    assert.ok(s.includes('vo.Proxy = None'));
    assert.ok(s.includes('"solve": int(asm.solve())'));
});
t('assembly: 各 action 分支齐全（create/add_part/ground/add_joint/solve/drive/release/suppress/delete/explode/resume）', () => {
    const s = assemblyScript({});
    for (const a of ['create', 'add_part', 'ground', 'add_joint', 'solve', 'drive', 'release', 'suppress', 'delete', 'explode', 'resume'])
        assert.ok(s.includes('action == "' + a + '"'), a);
    assert.ok(s.includes('asm.addObject(obj)'));
    assert.ok(s.includes('asm.newObject("App::Link", nm)'));
    assert.ok(s.includes('JointObject.GroundedJoint(g, obj)'));
    assert.ok(s.includes('j.Suppressed = True'));
    assert.ok(s.includes('doc.removeObject(nm)'));
    assert.ok(s.includes('fc_assembly_dry_'));
});
t('assembly v2.6.1: mutating action 统一包事务；solve≠0 / drive_mismatch → abort + rolled_back', () => {
    const s = assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Revolute', part1: 'A', part2: 'B' });
    assert.ok(s.includes('def _asm_dispatch(doc):'));
    assert.ok(s.includes('doc.openTransaction("fc_assembly:" + action)'));
    assert.ok(s.includes('doc.commitTransaction()'));
    assert.ok(s.includes('doc.abortTransaction()'));
    assert.ok(s.includes('out.get("solve")'));
    assert.ok(s.includes('out.get("drive_mismatch") is True'));
    assert.ok(s.includes('out["rolled_back"] = True'));
    assert.equal(s.includes('doc.openTransaction("fc_assembly:delete")'), false, 'delete 不再自己开事务（外层统一）');
});
t('partdesign v2.6.1: create_body 也包事务（和 add_feature 对齐）', () => {
    const s = partDesignScript({ action: 'create_body', bodyName: 'Body' });
    assert.ok(s.includes('doc.openTransaction("fc_partdesign:create_body")'));
    assert.ok(s.includes('doc.commitTransaction()'));
    assert.ok(s.includes('doc.abortTransaction()'));
});
t('assembly: formatter —— solve 码 / 组件 / 关节 / 无 ground 警告 / dry_run', () => {
    const ok = __internals.formatAssemblyInfo({
        action: 'solve', doc: 'D', assembly: 'Asm', solve: 0,
        components: [{ name: 'Base', type: 'Part::Box', grounded: true, pos: [0, 0, 0], yaw: 0, volume: 16000 },
            { name: 'Crank', type: 'Part::Feature', grounded: false, connected: true, pos: [45.3, 38.1, 10], yaw: 30, volume: 7392.7 }],
        joints: [{ name: 'J1', type: 'Revolute', suppressed: false, driven: false, ref1: 'Base.Face6', ref2: 'Crank.Face1' }],
    });
    assert.ok(ok.startsWith('✓ fc_assembly solve'));
    assert.ok(ok.includes('solve: 0 · 成功'));
    assert.ok(ok.includes('components (2)'));
    assert.ok(ok.includes('Base · Part::Box [grounded]'));
    assert.ok(ok.includes('yaw=30°'));
    assert.ok(ok.includes('J1 · Revolute · Base.Face6 ↔ Crank.Face1'));
    const bad = __internals.formatAssemblyInfo({ action: 'solve', doc: 'D', assembly: 'Asm', solve: -3, components: [{ name: 'B', type: 'Part::Box', grounded: false }] });
    assert.ok(bad.startsWith('⚠ fc_assembly solve'));
    assert.ok(bad.includes('约束冲突'));
    assert.ok(bad.includes('没有 grounded 零件'));
    const drive = __internals.formatAssemblyInfo({ action: 'drive', doc: 'D', assembly: 'Asm', solve: 0, joint: 'J1', base_type: 'Revolute', value: 60, achieved: 60, side: '2', nudged: true });
    assert.ok(drive.includes('achieved=60'));
    assert.ok(drive.includes('nudged'));
    const mm = __internals.formatAssemblyInfo({ action: 'drive', doc: 'D', assembly: 'Asm', solve: 0, joint: 'J4', base_type: 'Slider', value: 10, achieved: 10, side: '1' });
    assert.ok(mm.includes('value=10 mm'));
    const dry = __internals.formatAssemblyInfo({ action: 'add_part', doc: 'D', assembly: 'Asm', part: 'Crank', source: 'Crank', linked: false, dry_run: true });
    assert.ok(dry.includes('dry_run: true'));
    assert.ok(dry.includes('part: Crank ← Crank'));
});
t('assembly: envelope 新码 ASSEMBLY_* + classifyReceipt', () => {
    for (const c of ['ASSEMBLY_FAILED', 'ASSEMBLY_SOLVE_FAILED', 'ASSEMBLY_DRIVE_FAILED'])
        assert.ok(isKnownCode(c), c);
    assert.deepEqual(classifyReceipt('fc-assembly', '✗ 文档不存在: x'), { ok: false, code: 'ASSEMBLY_FAILED' });
    assert.deepEqual(classifyReceipt('fc-assembly', '✗ 不认识的 action: x'), { ok: false, code: 'INVALID_ARGS' });
});
// ── scripts.js: enclosureScript（v2.3.0 外壳生成契约 op）──
t('enclosure: FC_ENCLOSURE_JSON / ERR 标记 + 默认 closure snap', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('FC_ENCLOSURE_JSON'));
    assert.ok(s.includes('FC_ENCLOSURE_ERR'));
    assert.ok(s.includes('closure = "snap"'));
    assert.ok(s.includes('class _EncFail(Exception):'));
});
t('enclosure: board / 孔距 / ports / 结构参数透传', () => {
    const s = enclosureScript({
        boardW: 85, boardH: 56, boardT: 1.5, pitchX: 58, pitchY: 49, inset: 3.5, mountDia: 2.75,
        ports: { front: [["usbc", 11.5]], left: [["eth", 42]] },
        wall: 2.4, cavZ: 16, docName: 'D',
    });
    for (const k of ['board_w = 85', 'board_h = 56', 'mount_pitch_x = 58', 'mount_pitch_y = 49',
        'ports_spec = json.loads(', 'wall = 2.4', 'cav_z = 16', 'docname = "D"'])
        assert.ok(s.includes(k), k);
});
t('enclosure: z 带避让 —— 接口带与卡扣窗口带错开（窗口在接口带上方，放不下时报错建议加大 cav_z）', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_port_openings():'));
    assert.ok(s.includes('def _enc_port_band():'));
    assert.ok(s.includes('def _enc_snap_band():'));
    assert.ok(s.includes('if z0 <= pz1:'));
    assert.ok(s.includes('内腔太矮'));
    assert.ok(s.includes('z0 = bt - port_clearance'));
    assert.ok(s.includes('z1 = bt + h'));
    assert.ok(s.includes('return min(o["z0"] for o in ops), max(o["z1"] for o in ops)'));
});
t('enclosure: 悬臂钩带 45° lead-in 斜坡（截面拉伸真几何）+ undercut 卡肩 lip 熔接实壁', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_ramped_hook(axis, sign, face, along, width, hookP, hz0, hz1, ch):'));
    assert.ok(s.includes('Part.Face(wire).extrude(extr)'));
    assert.ok(s.includes('base = base.cut(wins).fuse(lips)'));
    assert.ok(s.includes('snap_lead_in'));
});
t('enclosure: 五关验收判据 —— fit / holes（实测孔距）/ snap（抬盖测试）/ audit / mesh', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_criteria(base, lid, info):'));
    assert.ok(s.includes('def _enc_measure_holes(base):'));
    assert.ok(s.includes('def _enc_snap_retention(base, lid):'));
    assert.ok(s.includes('base.common(up)') && s.includes('ov.Volume'));
    assert.ok(s.includes('MeshPart.meshFromShape'));
    assert.ok(s.includes('crit["fit"]') && s.includes('crit["holes"]') && s.includes('crit["snap"]'));
    assert.ok(s.includes('crit["audit"]') && s.includes('crit["mesh"]'));
});
t('enclosure: dry_run 临时副本回滚 + fc_enclosure_dry_ 标记', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49, dryRun: true });
    assert.ok(s.includes('fc_enclosure_dry_'));
    assert.ok(s.includes('_fc_dry_run(_enc_doc_obj'), 'v3.0.1：克隆走公共 _fc_dry_run');
    assert.equal(s.includes('saveCopy(_enc_tmp)'), false, '旧内联样板应已收敛');
    assert.ok(s.includes('["reverted"] = True'));
});
t('enclosure: formatter —— 五关判据逐行 / dry_run', () => {
    const ok = __internals.formatEnclosure({
        doc: 'D', closure: 'snap', all_pass: true,
        base: { volume: 22598.7, faces: 111, solids: 1 },
        lid: { volume: 11940.3, faces: 82, solids: 1 },
        dims: { out: [90.8, 61.8, 18.4], cav: [86, 57], style: {
            corner_radius: 2.4, seam_chamfer: 0.5, port_fillet: 0.8, port_chamfer: 0.4,
            snap_sides: ['left', 'right'], finger_notch: { side: 'back', width: 8, height: 1.2 },
        } },
        criteria: {
            fit: { pass: true, clearance_per_side: [0.5, 0.5] },
            holes: { pass: true, measured: { pitch_x: 58, pitch_y: 49 }, expected: [58, 49] },
            snap: { pass: true, free_lift_mm: 0.2, engage_lift_mm: 0.4, engage_overlap_mm3: 5.4 },
            audit: { pass: true, base_valid: true, lid_valid: true },
            mesh: { pass: true, base: { solid: true, facets: 1228 } },
        },
    });
    assert.ok(ok.startsWith('✓ fc_enclosure'));
    assert.ok(ok.includes('closure=snap'));
    assert.ok(ok.includes('✓ fit'));
    assert.ok(ok.includes('孔距 58 × 49'));
    assert.ok(ok.includes('咬合'));
    assert.ok(ok.includes('造型: 外圆角 R2.4 mm'));
    assert.ok(ok.includes('卡扣: left / right'));
    assert.ok(ok.includes('指槽: back 8 × 1.2 mm'));
    assert.ok(ok.includes('全部通过'));
    const bad = __internals.formatEnclosure({ doc: 'D', closure: 'snap', all_pass: false, criteria: { snap: { pass: false, free_lift_mm: 0.8, engage_lift_mm: null } } });
    assert.ok(bad.startsWith('⚠ fc_enclosure'));
    assert.ok(bad.includes('✗ snap'));
});
t('enclosure: usb_stack 开孔 + board_t 计入接口带 + 腔高不够不再静默截断', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, boardT: 1.5, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('"usb_stack": (15.0, 16.5)'), 'PORT_SIZES 缺 usb_stack');
    assert.ok(s.includes('port_clearance = 0.4'), '默认接口孔底余量应为 0.4');
    assert.ok(s.includes('z0 = bt - port_clearance'), '接口孔底应加 port_clearance');
    assert.ok(s.includes('z1 = bt + h'), '接口孔顶应按各自 PORT_SIZES 高度');
    assert.ok(s.includes('接口开孔带顶'), '腔高不够应有明确报错');
    assert.ok(s.includes('加大 cav_z'), '腔高不够应给建议值');
    assert.ok(s.includes('"port_band": [round(pz0, 2), round(pz1, 2)]'), 'dims 应带 port_band');
});
t('enclosure v2.6: 接口独立开窗（真实高度 + 圆角 + 外口倒角）', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('port_clearance = 0.4'));
    assert.ok(s.includes('port_fillet = 0.8'));
    assert.ok(s.includes('port_chamfer = 0.4'));
    assert.ok(s.includes('def _enc_port_cutter(op):'));
    assert.ok(s.includes('def _enc_port_outer_edges(shape, op):'));
    assert.ok(s.includes('c = c.makeFillet(r, es)'));
    assert.ok(s.includes('base = base.makeChamfer(pc, outer_edges)'));
    assert.ok(s.includes('"port_clearance": port_clearance'));
});
t('enclosure v2.6: 外圆角 / 接缝倒角 / 卡扣自动选边 / 指槽', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('corner_radius = 2.4'));
    assert.ok(s.includes('seam_chamfer = 0.5'));
    assert.ok(s.includes('snap_sides_spec = "auto"'));
    assert.ok(s.includes('finger_notch = True'));
    assert.ok(s.includes('def _enc_rounded_prism(l, w, h, r):'));
    assert.ok(s.includes('def _enc_ring_edges(shape, z):'));
    assert.ok(s.includes('def _enc_snap_sides():'));
    assert.ok(s.includes('def _enc_notch_side(snap_sides):'));
    assert.ok(s.includes('def _enc_notch_cut(side):'));
    assert.ok(s.includes('snap_info = {"band": [round(sz0, 2), round(sz1, 2)], "count": len(snap_sides), "sides": snap_sides}'));
    assert.ok(s.includes('notch_info = {"side": notch_side, "width": round(notch_width, 2), "height": round(notch_height, 2)}'));
});
t('enclosure v2.6: 卡扣边可显式指定；指槽/圆角/倒角可关闭', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49, snapSides: 'left,right',
        fingerNotch: false, cornerRadius: 0, seamChamfer: 0, portFillet: 0, portChamfer: 0, portClearance: 0 });
    assert.ok(s.includes('snap_sides_spec = "left,right"'));
    assert.ok(s.includes('finger_notch = False'));
    assert.ok(s.includes('corner_radius = 0'));
    assert.ok(s.includes('seam_chamfer = 0'));
    assert.ok(s.includes('port_fillet = 0'));
    assert.ok(s.includes('port_chamfer = 0'));
    assert.ok(s.includes('port_clearance = 0'));
    assert.ok(s.includes('pairs = [("left", "right"), ("front", "back")]'));
    assert.ok(s.includes('counts[p[0]] + counts[p[1]]'));
    assert.ok(s.includes('for s in ("back", "front", "left", "right"):'));
    assert.ok(s.includes('if s not in snap_sides:'));
    assert.ok(s.includes('return None'));
});
t('enclosure: zero2w 预设（65×30 / 58×23 / 板厚 1.6 / 三接口同边）+ mini_hdmi / micro_usb 开孔', () => {
    const z = __internals.BOARD_PRESETS.zero2w;
    assert.ok(z, 'BOARD_PRESETS 缺 zero2w');
    assert.equal(z.board_w, 65);
    assert.equal(z.board_h, 30);
    assert.equal(z.board_t, 1.6);
    assert.equal(z.mount_pitch_x, 58);
    assert.equal(z.mount_pitch_y, 23);
    assert.equal(z.mount_inset, 3.5);
    assert.equal(z.mount_dia, 2.7);
    assert.equal(z.cav_z, 16.0);
    assert.deepEqual(z.ports.front, [['mini_hdmi', 12.4], ['micro_usb', 41.4], ['micro_usb', 54.0]]);
    assert.equal(z.ports.right, undefined, 'zero2w 的接口都在 front 长边');
    const s = enclosureScript({ boardW: 65, boardH: 30, boardT: 1.6, pitchX: 58, pitchY: 23 });
    assert.ok(s.includes('"mini_hdmi": (12.0, 4.0)'), 'PORT_SIZES 缺 mini_hdmi');
    assert.ok(s.includes('"micro_usb": (8.8, 3.2)'), 'PORT_SIZES 缺 micro_usb');
});
t('enclosure: formatter 显示接口带 + 预设端口类型都在 PORT_SIZES 表里', () => {
    const txt = __internals.formatEnclosure({
        doc: 'D', closure: 'snap', all_pass: true,
        dims: { out: [90.8, 61.8, 29.4], cav: [86, 57], port_band: [6.4, 25.4] },
        criteria: {},
    });
    assert.ok(txt.includes('接口带: z 6.4 – 25.4 mm'), txt);
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    for (const [name, p] of Object.entries(__internals.BOARD_PRESETS)) {
        for (const edge of Object.keys(p.ports)) {
            for (const ent of p.ports[edge]) {
                assert.ok(s.includes('"' + String(ent[0]).toLowerCase() + '":'),
                    name + ' 用了 PORT_SIZES 里没有的类型: ' + ent[0]);
            }
        }
    }
});
t('enclosure: envelope 新码 ENCLOSURE_* / SNAP_NOT_ENGAGED + classifyReceipt', () => {
    for (const c of ['ENCLOSURE_PASS', 'ENCLOSURE_FAILED', 'ENCLOSURE_FIT_FAILED', 'SNAP_NOT_ENGAGED', 'ENCLOSURE_AUDIT_FAILED', 'ENCLOSURE_MESH_FAILED'])
        assert.ok(isKnownCode(c), c);
    assert.deepEqual(classifyReceipt('fc-enclosure', '✗ 内腔太矮：接口开孔带顶 14.5 ≥ 卡扣窗口底 15.0'), { ok: false, code: 'ENCLOSURE_FAILED' });
    assert.equal(CODES.ENCLOSURE_PASS.ok, true);
    assert.equal(CODES.SNAP_NOT_ENGAGED.ok, false);
});
