/**
 * helper 联调测试：走与工具面**同一条通道**（lib/rpc.js → runtime/fc_rpc.py → XML-RPC 9875）
 * 和**同一份脚本**（lib/scripts.js），覆盖 ping → 建文档 → 建模 → 体检 → 三格式导出 → 截图。
 *
 * 每一步都有断言：体积 24000 mm³、audit 三态、三格式落盘 bytes>0、截图 b64 非空、
 * 异步任务 done + 持久命名空间取回、结构化对象 建/改/查/删 环、任务历史可读、
 * FEM 求解出结果、快照落盘 + 恢复后重开文档体积正确。任何断言失败 exit 1——绿灯 = 全链路绿。
 *
 * 跑法（本机无 node on PATH，用 DSH 的 Electron 当 node）：
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe' tests\e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rpcCall, findPython } from '../lib/rpc.js';
import { auditScript, exportScript, snapshotScript, restoreScript, activate3DViewScript, techDrawScript, techDrawDimensionScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript } from '../lib/scripts.js';
import { createToolSpecs, VERSION } from '../lib/tool-specs.js';
import { sha256File } from '../lib/deliver-integrity.js';

const NL = String.fromCharCode(10);
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');
const report = [];
const failures = [];

const say = (k, v) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    report.push(k + ': ' + String(s).slice(0, 400));
    console.error('· ' + k);
};
const expect = (k, cond, detail) => {
    if (!cond)
        failures.push(k + (detail ? ': ' + String(detail).slice(0, 300) : ''));
};
const resOf = (r) => (r.ok && r.result && typeof r.result === 'object' && !Array.isArray(r.result) ? r.result : {});
const execTextOf = (r) => {
    const res = resOf(r);
    return String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
};
const finish = () => {
    console.log(report.join(NL));
    if (failures.length) {
        console.log('E2E_FAIL（' + String(failures.length) + ' 条断言失败）');
        for (const f of failures)
            console.log('  ✗ ' + f);
        process.exit(1);
    }
    console.log('E2E_DONE');
    // 显式退出：daemon 已 unref，这里再兜一道，确保短命脚本必退。
    process.exit(0);
};
// 致命失败（后续步骤依赖它）：立即收尾退出。
const die = (why) => {
    failures.push('致命: ' + why);
    finish();
};

// v2.0.0：工具面直调（createToolSpecs + execute），用于端到端交付包验收段——不再绕过工具包装层。
const e2eToolSpecs = createToolSpecs({ get: () => undefined }, {});
const e2eTool = (name) => {
    const hit = e2eToolSpecs.find((s) => s.spec.name === name);
    if (!hit)
        throw new Error('工具面缺少 ' + name);
    return hit.spec;
};
const runTool = async (name, args) => {
    const r = await e2eTool(name).execute(args, {});
    return r && typeof r.text === 'string' ? r.text : '';
};

say('python', findPython());
try {
    fs.mkdirSync(outDir, { recursive: true });
}
catch { /* 已存在或无权限——导出断言会抓到 */ }

// 1) ping（兼在线探测）：FreeCAD 不在线 → 打 E2E_SKIP 行 + exit 0（参照 e2e-headless 的 SKIP 写法）；
//    DSH_E2E_REQUIRE_ONLINE=1 → 保持原 FAIL 行为（显式要求在线）。
const ping = await rpcCall('ping', [], { timeoutMs: 8000 });
say('ping', ping);
if (!ping.ok) {
    if (String(process.env.DSH_E2E_REQUIRE_ONLINE || '') === '1')
        die('ping 失败: ' + String(ping.error));
    console.log('E2E_SKIP: FreeCAD RPC 不在线（' + String(ping.error) + '）——跳过 e2e；需要在线执行请置 DSH_E2E_REQUIRE_ONLINE=1');
    process.exit(0);
}

// 1b) v2.1.0：fc_health 能力矩阵（结构化 capabilities + 文本矩阵 + 工具数 = manifest）
const toolCount = e2eToolSpecs.length;
const health = await e2eTool('fc_health').execute({}, {});
say('health', { ok: health.ok, code: health.code, summary: health.capabilities && health.capabilities.summary });
expect('health.ok', health.ok === true, health.text.slice(0, 200));
expect('health.matrix', health.capabilities && health.capabilities.rpc.state === 'ok' &&
    health.capabilities.summary && health.capabilities.summary.registered === toolCount &&
    Array.isArray(health.capabilities.tools) && health.capabilities.tools.length === toolCount,
    'capabilities=' + JSON.stringify(health.capabilities && health.capabilities.summary));
expect('health.matrix.text', String(health.text).includes('能力矩阵:') && String(health.text).includes('tools: ' + toolCount + ' 已注册'),
    String(health.text).slice(-300));

// 2) 清掉旧测试文档（软失败：不阻断，但重名导致 create 失败会被下面的断言抓到）
const cleanupPy =
    'import FreeCAD\nfor n in list(FreeCAD.listDocuments()):\n    if n.startswith("fc_plugin_test"):\n        FreeCAD.closeDocument(n)';
const cleanup = await rpcCall('execute_code', [cleanupPy, null, false], { timeoutMs: 30000 });
say('cleanup', cleanup.ok ? 'ok' : cleanup);

// 3) 建文档
const cr = await rpcCall('create_document', ['fc_plugin_test'], { timeoutMs: 20000 });
say('create', cr);
if (!cr.ok || !resOf(cr).document_name)
    die('create_document 失败: ' + String(cr.ok ? '无 document_name' : cr.error));
const docName = String(resOf(cr).document_name);

// 4) 建模：20×30×40 长方体，断言体积 24000 mm³
const buildPy = [
    'import FreeCAD, Part',
    'doc = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'obj = doc.addObject("Part::Feature", "Box203040")',
    'obj.Shape = Part.makeBox(20, 30, 40)',
    'doc.recompute()',
    'print("VOLUME", obj.Shape.Volume)',
].join(NL);
const build = await rpcCall('execute_code', [buildPy, null, false], { timeoutMs: 60000 });
const buildTxt = execTextOf(build);
const vm = buildTxt.match(/VOLUME\s+([\d.]+)/);
say('build', build.ok ? (vm ? 'VOLUME=' + vm[1] : buildTxt.slice(0, 200)) : build);
expect('build.exec', build.ok && resOf(build).success === true, build.ok ? '' : String(build.error));
expect('build.volume', vm !== null && Math.abs(Number(vm[1]) - 24000) < 0.01,
    vm ? 'VOLUME=' + vm[1] : '没打印 VOLUME: ' + buildTxt.slice(0, 200));

// 5) 体检（lib/scripts.js 同一份脚本）：断言标记行可解析 + Box203040 是有效实体且体积对
const audit = await rpcCall('execute_code', [auditScript(), null, false], { timeoutMs: 60000 });
const auditTxt = execTextOf(audit);
const ai = auditTxt.indexOf('FC_AUDIT_JSON');
let auditRows = null;
if (ai >= 0) {
    try {
        auditRows = JSON.parse(auditTxt.slice(ai + 'FC_AUDIT_JSON'.length).split(NL)[0]);
    }
    catch { /* 下面断言会抓到 */ }
}
const row = Array.isArray(auditRows) ? auditRows.find((x) => x && x.name === 'Box203040') : null;
say('audit', Array.isArray(auditRows) ? auditRows.length + ' 行' : auditTxt.slice(0, 200));
expect('audit.exec', audit.ok && resOf(audit).success === true, audit.ok ? '' : String(audit.error));
expect('audit.marker', ai >= 0, '没有 FC_AUDIT_JSON 标记行');
expect('audit.box', row !== undefined && row !== null && row.valid === true &&
    Math.abs(Number(row.volume_mm3) - 24000) < 0.01,
    row ? JSON.stringify(row).slice(0, 200) : 'audit 行里没有 Box203040');

// 6) 多格式导出：断言回执可解析 + bytes>0 + 文件真实落盘 + 回读校验（v2.8.0 加 iges / brep）
for (const fmt of ['stl', 'glb', 'step', '3mf', 'iges', 'brep']) {
    const py = exportScript({ fmt, docName, objNames: [], outPath: null, baseDir: outDir });
    const r = await rpcCall('execute_code', [py, null, false], { timeoutMs: 120000 });
    const txt = execTextOf(r);
    const ji = txt.indexOf('FC_EXPORT_JSON');
    let info = null;
    if (ji >= 0) {
        try {
            info = JSON.parse(txt.slice(ji + 'FC_EXPORT_JSON'.length).split(NL)[0]);
        }
        catch { /* 下面断言会抓到 */ }
    }
    say('export_' + fmt, info ?? txt.slice(0, 200));
    expect('export_' + fmt + '.exec', r.ok && resOf(r).success === true, r.ok ? '' : String(r.error));
    expect('export_' + fmt + '.receipt', info !== null, '没有 FC_EXPORT_JSON: ' + txt.slice(0, 200));
    if (info) {
        expect('export_' + fmt + '.bytes', Number(info.bytes) > 0, 'bytes=' + String(info.bytes));
        let onDisk = false;
        try {
            onDisk = fs.statSync(String(info.path)).size > 0;
        }
        catch { /* 断言会抓到 */ }
        expect('export_' + fmt + '.file', onDisk, '文件不在盘上或为空: ' + String(info.path));
        expect('export_' + fmt + '.verify', info.verify && info.verify.ok === true,
            'verify=' + JSON.stringify(info.verify ?? null).slice(0, 200));
        expect('export_' + fmt + '.verify.valid', info.verify && info.verify.valid === true,
            'valid=' + String(info.verify && info.verify.valid));
        expect('export_' + fmt + '.verify.bytes', info.verify && Number(info.verify.bytes) === Number(info.bytes),
            'verify.bytes=' + String(info.verify && info.verify.bytes) + ' bytes=' + String(info.bytes));
    }
}

// 6b) v2.1.0：fc_measure（distance / angle / diameter / interference） + dry_run 预检
const measureDoc = 'fc_measure_probe';
const measureSetupPy = [
    'import FreeCAD',
    'if "fc_measure_probe" in FreeCAD.listDocuments():',
    '    FreeCAD.closeDocument("fc_measure_probe")',
    'd = FreeCAD.newDocument("fc_measure_probe")',
    'b = d.addObject("Part::Box", "MBox"); b.Length = 20; b.Width = 10; b.Height = 5',
    'b2 = d.addObject("Part::Box", "MBox2"); b2.Length = 20; b2.Width = 10; b2.Height = 5; b2.Placement.Base = FreeCAD.Vector(50, 0, 0)',
    'c = d.addObject("Part::Cylinder", "MCyl"); c.Radius = 3; c.Height = 10',
    'd.recompute()',
    'print("MEASURE_DOC", d.Name, b.Shape.Volume, c.Shape.Volume)',
].join(NL);
const measureSetup = await rpcCall('execute_code', [measureSetupPy, null, false], { timeoutMs: 30000 });
const measureSetupTxt = execTextOf(measureSetup);
say('measure_setup', measureSetupTxt.slice(0, 200));
expect('measure.setup', measureSetupTxt.includes('MEASURE_DOC fc_measure_probe'), measureSetupTxt.slice(0, 200));
const measureDist = await e2eTool('fc_measure').execute({ action: 'distance', doc_name: measureDoc, a: 'MBox.Face1', b: 'MBox.Face2' }, {});
say('measure_distance', measureDist.text.slice(0, 220));
expect('measure.distance', measureDist.ok === true && measureDist.result &&
    Math.abs(Number(measureDist.result.distance_mm) - 20) < 0.01,
    'distance=' + String(measureDist.result && measureDist.result.distance_mm) + ' text=' + measureDist.text.slice(0, 180));
const measureAngle = await e2eTool('fc_measure').execute({ action: 'angle', doc_name: measureDoc, a: 'MBox.Edge1', b: 'MBox.Edge2' }, {});
say('measure_angle', measureAngle.text.slice(0, 180));
expect('measure.angle', measureAngle.ok === true && measureAngle.result &&
    Math.abs(Number(measureAngle.result.acute_deg) - 90) < 0.01,
    'angle=' + String(measureAngle.result && measureAngle.result.acute_deg));
const measureDiam = await e2eTool('fc_measure').execute({ action: 'diameter', doc_name: measureDoc, a: 'MCyl' }, {});
say('measure_diameter', measureDiam.text.slice(0, 180));
expect('measure.diameter', measureDiam.ok === true && measureDiam.result &&
    Array.isArray(measureDiam.result.diameters) &&
    measureDiam.result.diameters.some((d) => Math.abs(Number(d.diameter) - 6) < 0.01),
    'diameters=' + JSON.stringify(measureDiam.result && measureDiam.result.diameters));
const measureHit = await e2eTool('fc_measure').execute({ action: 'interference', doc_name: measureDoc, a: 'MBox', b: 'MBox' }, {});
say('measure_interference_hit', measureHit.text.slice(0, 180));
expect('measure.interference.hit', measureHit.ok === false && measureHit.code === 'INTERFERENCE_FOUND' &&
    measureHit.result && measureHit.result.interferes === true,
    'code=' + measureHit.code + ' text=' + measureHit.text.slice(0, 180));
const measureNoHit = await e2eTool('fc_measure').execute({ action: 'interference', doc_name: measureDoc, objects: ['MBox', 'MBox2'] }, {});
say('measure_interference_nohit', measureNoHit.text.slice(0, 180));
expect('measure.interference.nohit', measureNoHit.ok === true && measureNoHit.result &&
    measureNoHit.result.interferes === false,
    'code=' + measureNoHit.code + ' text=' + measureNoHit.text.slice(0, 180));
const measureClosePy = [
    'import FreeCAD',
    'if "fc_measure_probe" in FreeCAD.listDocuments():',
    '    FreeCAD.closeDocument("fc_measure_probe")',
    'FreeCAD.setActiveDocument(' + JSON.stringify(docName) + ')',
    'print("MEASURE_CLEAN", list(FreeCAD.listDocuments().keys()))',
].join(NL);
const measureClose = await rpcCall('execute_code', [measureClosePy, null, false], { timeoutMs: 30000 });
expect('measure.cleanup', execTextOf(measureClose).includes('MEASURE_CLEAN'), execTextOf(measureClose).slice(0, 180));

const drySketch = await e2eTool('fc_sketch').execute({ action: 'create', doc_name: docName, sketch: 'E2EDrySketch', dry_run: true, timeout: 120 }, {});
const drySheet = await e2eTool('fc_spreadsheet').execute({ action: 'create', doc_name: docName, sheet: 'E2EDrySheet', dry_run: true, timeout: 120 }, {});
const dryBody = await e2eTool('fc_partdesign').execute({ action: 'create_body', doc_name: docName, body: 'E2EDryBody', dry_run: true, timeout: 120 }, {});
say('dry_run', { sketch: drySketch.ok, sheet: drySheet.ok, body: dryBody.ok });
expect('dry_run.sketch', drySketch.ok === true && drySketch.text.includes('dry_run: true') && drySketch.text.includes('已回滚'),
    drySketch.text.slice(0, 200));
expect('dry_run.sheet', drySheet.ok === true && drySheet.text.includes('dry_run: true') && drySheet.text.includes('已回滚'),
    drySheet.text.slice(0, 200));
expect('dry_run.body', dryBody.ok === true && dryBody.text.includes('dry_run: true') && dryBody.text.includes('已回滚'),
    dryBody.text.slice(0, 200));
const dryCheckPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'print("DRY_ABSENT", d.getObject("E2EDrySketch") is None, d.getObject("E2EDrySheet") is None, d.getObject("E2EDryBody") is None)',
].join(NL);
const dryCheck = await rpcCall('execute_code', [dryCheckPy, null, false], { timeoutMs: 30000 });
const dryCheckTxt = execTextOf(dryCheck);
say('dry_check', dryCheckTxt.slice(0, 180));
expect('dry_run.absent', /DRY_ABSENT True True True/.test(dryCheckTxt), dryCheckTxt.slice(0, 180));

// 7) 截图：断言 b64 非空
const shot = await rpcCall('get_active_screenshot', ['Isometric', 480, 270, null, docName], { timeoutMs: 60000 });
const b64len = shot.ok && typeof shot.result === 'string' ? shot.result.length : 0;
say('screenshot', shot.ok ? { ok: true, b64len } : shot);
expect('screenshot', b64len > 100, 'b64len=' + String(b64len) + '（没有匹配的显示视图？）');

// 8) 异步执行：启动 → 轮询 → 持久命名空间取回（fc_rt_do_async / fc_rt_job 同通道）
const asyncPy = [
    'import Part',
    '_fc_e2e_async_shape = Part.makeBox(5, 5, 5)',
    '_fc_e2e_async_done = True',
].join(NL);
const la = await rpcCall('execute_code_async', [asyncPy], { timeoutMs: 20000 });
const laRes = resOf(la);
say('async_launch', la.ok ? { job_id: laRes.job_id } : la);
expect('async.launch', la.ok && laRes.success === true && typeof laRes.job_id === 'string',
    la.ok ? String(laRes.error ?? '') : String(la.error));
if (la.ok && laRes.success === true && typeof laRes.job_id === 'string') {
    let job = null;
    for (let i = 0; i < 20; i++) {
        const st = await rpcCall('get_async_status', [String(laRes.job_id)], { timeoutMs: 10000 });
        if (st.ok && resOf(st).success === true) {
            job = resOf(st).job;
            if (job && (job.state === 'done' || job.state === 'failed'))
                break;
        }
        await new Promise((r) => setTimeout(r, 500));
    }
    say('async_job', job ?? '未取到状态');
    expect('async.state', job !== null && job.state === 'done',
        job ? 'state=' + String(job.state) + ' ' + String(job.error ?? '') : '轮询 20 次未取到状态');
    // 持久命名空间：异步 worker 写的变量，同步 GUI 线程应可见（5³ = 125 mm³）
    const pick = await rpcCall('execute_code', ['print("ASYNC_VOL", _fc_e2e_async_shape.Volume)'], { timeoutMs: 20000 });
    const pv = execTextOf(pick).match(/ASYNC_VOL\s+([\d.]+)/);
    expect('async.namespace', pv !== null && Math.abs(Number(pv[1]) - 125) < 0.01,
        pv ? 'ASYNC_VOL=' + pv[1] : '同步命名空间取不到变量: ' + execTextOf(pick).slice(0, 200));
}

// 9) 结构化对象操作：建 Part::Cylinder（体积 π·r²·h）→ 改 Height → get 核对 → 删
const cyl = await rpcCall('create_object',
    [docName, { Name: 'E2ECyl', Type: 'Part::Cylinder', Properties: { Radius: 5, Height: 10 } }],
    { timeoutMs: 30000 });
const cylRes = resOf(cyl);
say('obj_create', cyl.ok ? { object_name: cylRes.object_name, mutation: cylRes.mutation_outcome } : cyl);
expect('obj.create', cyl.ok && cylRes.success === true && typeof cylRes.object_name === 'string',
    cyl.ok ? String(cylRes.error ?? cylRes.mutation_outcome) : String(cyl.error));
if (cyl.ok && cylRes.success === true && typeof cylRes.object_name === 'string') {
    const cylName = String(cylRes.object_name);
    const volCheck = await rpcCall('execute_code', [
        'import FreeCAD\nprint("CYL_VOL", FreeCAD.getDocument(' + JSON.stringify(docName) +
        ').getObject(' + JSON.stringify(cylName) + ').Shape.Volume)',
    ], { timeoutMs: 20000 });
    const cv = execTextOf(volCheck).match(/CYL_VOL\s+([\d.eE+-]+)/);
    expect('obj.create.volume', cv !== null && Math.abs(Number(cv[1]) - Math.PI * 25 * 10) < 0.5,
        cv ? 'CYL_VOL=' + cv[1] : '体积读不到: ' + execTextOf(volCheck).slice(0, 150));

    const edit = await rpcCall('edit_object', [docName, cylName, { Properties: { Height: 20 } }], { timeoutMs: 30000 });
    say('obj_edit', edit.ok ? resOf(edit) : edit);
    expect('obj.edit', edit.ok && resOf(edit).success === true,
        edit.ok ? String(resOf(edit).error ?? '') : String(edit.error));

    const get = await rpcCall('get_object', [docName, cylName], { timeoutMs: 30000 });
    // serialize_value 把 Quantity 序列化成带单位字符串（"20.0 mm"）——parseFloat 取数
    const getHeight = get.ok ? parseFloat(String(resOf(get).Properties?.Height)) : NaN;
    say('obj_get', get.ok ? { Height: getHeight } : get);
    expect('obj.get', get.ok && Math.abs(getHeight - 20) < 1e-6, 'Height=' + String(getHeight));

    const del = await rpcCall('delete_object', [docName, cylName], { timeoutMs: 30000 });
    say('obj_delete', del.ok ? resOf(del) : del);
    expect('obj.delete', del.ok && resOf(del).success === true,
        del.ok ? String(resOf(del).error ?? '') : String(del.error));
}

// 9b) 同步任务历史：get_task_status(null) 应返回任务列表（本次 e2e 已跑过多次 execute_code）
const hist = await rpcCall('get_task_status', [null], { timeoutMs: 15000 });
say('task_history', hist.ok ? { tasks: Array.isArray(resOf(hist).tasks) ? resOf(hist).tasks.length : '?' } : hist);
expect('task.history', hist.ok && resOf(hist).success === true && Array.isArray(resOf(hist).tasks),
    hist.ok ? '' : String(hist.error));

// 9c) 选择锚点：用户没选择时失败也是合法形态——断言回执结构完整（success 或 error 二选一）
const sel = await rpcCall('get_current_selection_anchor', [docName], { timeoutMs: 15000 });
say('selection', sel.ok ? resOf(sel) : sel);
expect('selection.shape', sel.ok && (resOf(sel).success === true || typeof resOf(sel).error === 'string'),
    sel.ok ? '' : String(sel.error));

// 9d) FEM 求解冒烟：分析+材料+gmsh 网格+约束 → CalculiX 求解（实测管线，约 10-60s）
const femA = await rpcCall('create_object',
    [docName, { Name: 'E2EAnalysis', Type: 'Fem::AnalysisPython', Properties: {} }],
    { timeoutMs: 30000 });
say('fem_analysis', femA.ok ? resOf(femA).mutation_outcome : femA);
expect('fem.analysis', femA.ok && resOf(femA).success === true,
    femA.ok ? String(resOf(femA).error ?? '') : String(femA.error));
if (femA.ok && resOf(femA).success === true) {
    await rpcCall('create_object', [docName, {
        Name: 'E2EMaterial', Type: 'Fem::MaterialCommon', Analysis: 'E2EAnalysis',
        Properties: { Material: { Name: 'CalculiX-Steel', YoungsModulus: '210000 MPa', PoissonRatio: '0.30', Density: '7900 kg/m^3' } },
    }], { timeoutMs: 30000 });
    const femMesh = await rpcCall('create_object', [docName, {
        Name: 'E2EMesh', Type: 'Fem::FemMeshGmsh', Analysis: 'E2EAnalysis',
        Properties: { Part: 'Box203040', CharacteristicLengthMax: 5.0 },
    }], { timeoutMs: 120000 });
    say('fem_mesh', femMesh.ok ? resOf(femMesh).mutation_outcome : femMesh);
    expect('fem.mesh', femMesh.ok && resOf(femMesh).success === true,
        femMesh.ok ? String(resOf(femMesh).error ?? '') : String(femMesh.error));
    await rpcCall('create_object', [docName, {
        Name: 'E2EFixed', Type: 'Fem::ConstraintFixed', Analysis: 'E2EAnalysis',
        Properties: { References: [{ object_name: 'Box203040', face: 'Face1' }] },
    }], { timeoutMs: 30000 });
    const femForce = await rpcCall('create_object', [docName, {
        Name: 'E2EForce', Type: 'Fem::ConstraintForce', Analysis: 'E2EAnalysis',
        Properties: { Force: '50 N', References: [{ object_name: 'Box203040', face: 'Face6' }], Direction: { object_name: 'Box203040', face: 'Face2' } },
    }], { timeoutMs: 30000 });
    expect('fem.force', femForce.ok && resOf(femForce).success === true,
        femForce.ok ? String(resOf(femForce).error ?? '') : String(femForce.error));
    const femRun = await rpcCall('run_fem_analysis', [docName, 'E2EAnalysis', 120], { timeoutMs: 150000 });
    const runRes = resOf(femRun);
    say('fem_run', femRun.ok ? { success: runRes.success, nodes: runRes.node_count, maxVM: runRes.max_von_mises_MPa } : femRun);
    expect('fem.run', femRun.ok && runRes.success === true && Number(runRes.node_count) > 0,
        femRun.ok ? String(runRes.error ?? 'node_count=' + String(runRes.node_count)) : String(femRun.error));
    expect('fem.vonmises', femRun.ok && runRes.success === true && Number.isFinite(Number(runRes.max_von_mises_MPa)),
        'max_von_mises=' + String(runRes.max_von_mises_MPa));
}

// 9e) 零件库冒烟：get_parts_list 应返回列表（未装库时空列表也是合法形态）
const partsR = await rpcCall('get_parts_list', [], { timeoutMs: 15000 });
say('parts_list', partsR.ok ? { count: Array.isArray(partsR.result) ? partsR.result.length : '?' } : partsR);
expect('parts.list', partsR.ok && Array.isArray(partsR.result), partsR.ok ? '' : String(partsR.error));

// 9f) reload_document 冒烟：新文档 → saveAs 到 temp → 重载 → 期望 success + document_name
await rpcCall('execute_code', ['import FreeCAD\nfor n in list(FreeCAD.listDocuments()):\n    if n == "fc_reload_probe": FreeCAD.closeDocument(n)'], { timeoutMs: 15000 });
const rlSetup = await rpcCall('execute_code', [
    'import FreeCAD, Part, os, tempfile\n' +
    'doc = FreeCAD.newDocument("fc_reload_probe")\n' +
    'o = doc.addObject("Part::Feature", "R")\n' +
    'o.Shape = Part.makeBox(10, 10, 10)\n' +
    'doc.recompute()\n' +
    'p = os.path.join(tempfile.gettempdir(), "fc_reload_probe.FCStd")\n' +
    'doc.saveAs(p)\n' +
    'print("RL_SETUP_OK", os.path.exists(p))',
], { timeoutMs: 30000 });
const rlSetupTxt = execTextOf(rlSetup);
expect('reload.setup', rlSetup.ok && /RL_SETUP_OK True/.test(rlSetupTxt), rlSetupTxt.slice(0, 150));
const rlText = await runTool('fc_reload_document', { doc_name: 'fc_reload_probe' });
say('reload', rlText.slice(0, 240));
expect('reload.ok', rlText.includes('✓ 已重载'), rlText.slice(0, 220));
expect('reload.name', rlText.includes('fc_reload_probe'), rlText.slice(0, 220));
expect('reload.safety', rlText.includes('安全快照（重载前）:') && rlText.includes('_pre_reload_'), rlText.slice(0, 240));

// 9f-2) 未存盘文档：安全快照失败 → 中止重载，不关闭文档
const rlUnsavedSetup = await rpcCall('execute_code', ['import FreeCAD\nd = FreeCAD.newDocument("fc_reload_unsaved")\nprint("RL_UNSAVED_READY", d.Name)'], { timeoutMs: 15000 });
say('reload_unsaved_setup', execTextOf(rlUnsavedSetup).slice(0, 100));
const rlUnsavedText = await runTool('fc_reload_document', { doc_name: 'fc_reload_unsaved' });
say('reload_unsaved', rlUnsavedText.slice(0, 200));
expect('reload.unsaved_aborts', rlUnsavedText.includes('已中止重载') && rlUnsavedText.includes('未存盘'), rlUnsavedText.slice(0, 240));
const rlUnsavedCheck = await rpcCall('execute_code', ['import FreeCAD\nprint("RL_UNSAVED_STILL_OPEN", FreeCAD.getDocument("fc_reload_unsaved") is not None)'], { timeoutMs: 15000 });
expect('reload.unsaved_not_closed', /RL_UNSAVED_STILL_OPEN True/.test(execTextOf(rlUnsavedCheck)), execTextOf(rlUnsavedCheck).slice(0, 160));
await rpcCall('execute_code', ['import FreeCAD\nFreeCAD.closeDocument("fc_reload_unsaved")\nprint("RL_UNSAVED_CLOSED")'], { timeoutMs: 15000 });
// 清理：关 fc_reload_probe（重载后文档名按文件干命名，前缀匹配关闭）
await rpcCall('execute_code', ['import FreeCAD\nfor n in list(FreeCAD.listDocuments()):\n    if n.startswith("fc_reload_probe"): FreeCAD.closeDocument(n)'], { timeoutMs: 15000 });

// 9g-0) 邻接回归：delete_object → 立刻 create_spatial_comment（中间不隔任何操作）。
//       FreeCAD 26.3：事务外裸 removeObject() 留下粘性 HasPendingTransaction（commit/abort 清不掉），
//       阻塞注释写入（报 "Finish the current document transaction"）；addon _delete_object_gui 已于
//       2026-12-20 补丁（删除包事务）。本节是回归门：addon 回归时 comment.adj_create 变红。
//       注意：9g 注释段的删除与注释创建之间隔着 5 个 FEM 对象创建 + 求解，恰好会冲掉粘性态，
//       覆盖不了这条真实失败路径——测试要覆盖真实调用邻接，不只是各步功能。
const adjBox = await rpcCall('create_object', [docName, { Name: 'CommentAdjBox', Type: 'Part::Box', Properties: { Length: 5 } }], { timeoutMs: 30000 });
expect('comment.adj_setup', adjBox.ok && resOf(adjBox).success === true,
    adjBox.ok ? String(resOf(adjBox).error ?? '') : String(adjBox.error));
if (adjBox.ok && resOf(adjBox).success === true) {
    const adjName = String(resOf(adjBox).object_name);
    const adjDel = await rpcCall('delete_object', [docName, adjName], { timeoutMs: 30000 });
    expect('comment.adj_delete', adjDel.ok && resOf(adjDel).success === true,
        adjDel.ok ? String(resOf(adjDel).error ?? '') : String(adjDel.error));
    // 中间不隔任何操作——紧接着的注释创建必须成功（粘性态存在时会报 "Finish the current document transaction"）
    const adjCm = await rpcCall('create_spatial_comment', [docName, {
        text: 'E2E 邻接回归：删除后立刻注释',
        anchor: { type: 'point', position: { x: 0, y: 0, z: 0 } },
        kind: 'edit_request',
    }], { timeoutMs: 20000 });
    expect('comment.adj_create', adjCm.ok && resOf(adjCm).success === true,
        adjCm.ok ? String(resOf(adjCm).error ?? '无回执') : String(adjCm.error));
    if (adjCm.ok && resOf(adjCm).comment) {
        await rpcCall('delete_spatial_comment', [docName, String(resOf(adjCm).comment.id)], { timeoutMs: 15000 });
    }
}

// 9g) 空间注释生命周期：create → list → update(propose) → 拒直设 resolved → confirm → 点注释 → delete
//     锚在 Box203040（对象级）；sidecar 对未存盘文档落在 appdata/freecad_mcp_comments/{uid}。
const cmCreate = await rpcCall('create_spatial_comment', [docName, {
    text: 'E2E 注释：孔位与轴干涉',
    anchor: { object_name: 'Box203040' },
    kind: 'edit_request',
}], { timeoutMs: 20000 });
const cmCreateRes = resOf(cmCreate);
say('comment_create', cmCreate.ok ? { id: cmCreateRes.comment ? cmCreateRes.comment.id : '?', sidecar: cmCreateRes.sidecar_path } : cmCreate);
expect('comment.create', cmCreate.ok && cmCreateRes.success === true && cmCreateRes.comment && typeof cmCreateRes.comment.id === 'string',
    cmCreate.ok ? String(cmCreateRes.error ?? '无 id') : String(cmCreate.error));
const cmId = cmCreateRes.comment ? String(cmCreateRes.comment.id) : '';

// 默认列表（不含已解决）应包含它
const cmList1 = await rpcCall('list_spatial_comments', [docName, {}], { timeoutMs: 15000 });
const cmList1Res = resOf(cmList1);
const inList1 = Array.isArray(cmList1Res.comments) && cmList1Res.comments.some((c) => c.id === cmId);
say('comment_list', cmList1.ok ? { count: Array.isArray(cmList1Res.comments) ? cmList1Res.comments.length : '?' } : cmList1);
expect('comment.list', cmList1.ok && cmList1Res.success === true && inList1, '新建注释没出现在默认列表里');

// update：propose 解决方案（status=resolution_proposed + resolution_note）
const cmUpdate = await rpcCall('update_spatial_comment', [docName, cmId, {
    status: 'resolution_proposed',
    resolution_note: '把孔径放大 2mm',
}], { timeoutMs: 20000 });
const cmUpdateRes = resOf(cmUpdate);
expect('comment.update', cmUpdate.ok && cmUpdateRes.success === true && cmUpdateRes.comment && cmUpdateRes.comment.status === 'resolution_proposed',
    cmUpdate.ok ? String(cmUpdateRes.error ?? 'status!=' + String(cmUpdateRes.comment ? cmUpdateRes.comment.status : '?')) : String(cmUpdate.error));

// 直接设 resolved 应被 addon 拒（最终解决必须走 confirm）
const cmBadStatus = await rpcCall('update_spatial_comment', [docName, cmId, { status: 'resolved' }], { timeoutMs: 15000 });
expect('comment.update_reject_resolved', cmBadStatus.ok && resOf(cmBadStatus).success === false,
    'update 直接设 resolved 竟然成功了（应被 addon 拒）');

// confirm：最终标记 resolved
const cmConfirm = await rpcCall('confirm_spatial_comment_resolution', [docName, cmId, '已放大孔径'], { timeoutMs: 20000 });
const cmConfirmRes = resOf(cmConfirm);
expect('comment.confirm', cmConfirm.ok && cmConfirmRes.success === true && cmConfirmRes.comment && cmConfirmRes.comment.status === 'resolved',
    cmConfirm.ok ? String(cmConfirmRes.error ?? 'status!=' + String(cmConfirmRes.comment ? cmConfirmRes.comment.status : '?')) : String(cmConfirm.error));

// 默认列表应排除已解决；include_resolved 应包含
const cmList2 = await rpcCall('list_spatial_comments', [docName, {}], { timeoutMs: 15000 });
const cmList3 = await rpcCall('list_spatial_comments', [docName, { include_resolved: true }], { timeoutMs: 15000 });
const inList2 = Array.isArray(resOf(cmList2).comments) && resOf(cmList2).comments.some((c) => c.id === cmId);
const inList3 = Array.isArray(resOf(cmList3).comments) && resOf(cmList3).comments.some((c) => c.id === cmId);
expect('comment.list_excludes_resolved', cmList2.ok && !inList2, '已解决注释仍出现在默认列表里');
expect('comment.list_includes_resolved', cmList3.ok && inList3, 'include_resolved 列表里没有已解决注释');

// 再建一条自由点注释并删除
const cmPoint = await rpcCall('create_spatial_comment', [docName, {
    text: 'E2E 自由点注释',
    anchor: { type: 'point', position: { x: 1, y: 2, z: 3 } },
}], { timeoutMs: 20000 });
const cmPointId = resOf(cmPoint).comment ? String(resOf(cmPoint).comment.id) : '';
expect('comment.point_create', cmPoint.ok && resOf(cmPoint).success === true && cmPointId !== '', '自由点注释创建失败');
const cmDelete = await rpcCall('delete_spatial_comment', [docName, cmPointId], { timeoutMs: 15000 });
expect('comment.delete', cmDelete.ok && resOf(cmDelete).success === true,
    cmDelete.ok ? String(resOf(cmDelete).error ?? '') : String(cmDelete.error));
const cmList4 = await rpcCall('list_spatial_comments', [docName, { include_resolved: true }], { timeoutMs: 15000 });
const stillThere = Array.isArray(resOf(cmList4).comments) && resOf(cmList4).comments.some((c) => c.id === cmPointId);
expect('comment.delete_removes', cmList4.ok && !stillThere, '删除后注释仍在列表里');

// 9h) v2.10.0（恢复自 v0.9.0 / v0.11.0）：TechDraw 工程图导出——单前视图 PDF + 双视图 SVG →
//     回执可解析 + 文件落盘 bytes>0；会在 fc_plugin_test 里新增 Page/Template/View 对象。
const tdParse = (txt) => {
    const i = txt.indexOf('FC_TECHDRAW_JSON');
    if (i < 0) return null;
    try { return JSON.parse(txt.slice(i + 'FC_TECHDRAW_JSON'.length).split(NL)[0]); } catch { return null; }
};
const tdPdfPy = techDrawScript({ docName, objNames: ['Box203040'], views: ['front'], scale: null, fmt: 'pdf', outPath: path.join(outDir, 'fc_td_e2e.pdf'), baseDir: '', templateName: null });
const tdPdf = await rpcCall('execute_code', [tdPdfPy, null, false], { timeoutMs: 90000 });
const tdPdfTxt = execTextOf(tdPdf);
const tdPdfInfo = tdParse(tdPdfTxt);
say('techdraw_pdf', tdPdfInfo ? { bytes: tdPdfInfo.bytes, page: tdPdfInfo.page } : tdPdfTxt.slice(0, 200));
expect('techdraw.pdf.exec', tdPdf.ok && resOf(tdPdf).success === true, tdPdf.ok ? '' : String(tdPdf.error));
expect('techdraw.pdf.receipt', tdPdfInfo !== null, '没有 FC_TECHDRAW_JSON: ' + tdPdfTxt.slice(0, 200));
if (tdPdfInfo) {
    expect('techdraw.pdf.bytes', Number(tdPdfInfo.bytes) > 0, 'bytes=' + String(tdPdfInfo.bytes));
    let onDisk = false;
    try { onDisk = fs.statSync(String(tdPdfInfo.path)).size > 0; } catch { /* 断言会抓到 */ }
    expect('techdraw.pdf.file', onDisk, '文件不在盘上或为空: ' + String(tdPdfInfo.path));
}
const tdSvgPy = techDrawScript({ docName, objNames: ['Box203040'], views: ['front', 'top'], scale: null, fmt: 'svg', outPath: path.join(outDir, 'fc_td_e2e.svg'), baseDir: '', templateName: null, title: 'E2EPart' });
const tdSvg = await rpcCall('execute_code', [tdSvgPy, null, false], { timeoutMs: 90000 });
const tdSvgTxt = execTextOf(tdSvg);
const tdSvgInfo = tdParse(tdSvgTxt);
say('techdraw_svg', tdSvgInfo ? { bytes: tdSvgInfo.bytes, views: Array.isArray(tdSvgInfo.views) ? tdSvgInfo.views.length : '?' } : tdSvgTxt.slice(0, 200));
expect('techdraw.svg.receipt', tdSvgInfo !== null, '没有 FC_TECHDRAW_JSON: ' + tdSvgTxt.slice(0, 200));
if (tdSvgInfo) {
    expect('techdraw.svg.bytes', Number(tdSvgInfo.bytes) > 0, 'bytes=' + String(tdSvgInfo.bytes));
    expect('techdraw.svg.views', Array.isArray(tdSvgInfo.views) && tdSvgInfo.views.length === 2, 'views=' + JSON.stringify(tdSvgInfo.views));
    let onDisk = false;
    try { onDisk = fs.statSync(String(tdSvgInfo.path)).size > 0; } catch { /* 断言会抓到 */ }
    expect('techdraw.svg.file', onDisk, '文件不在盘上或为空: ' + String(tdSvgInfo.path));
    // 标题栏回填：图名 E2EPart 应出现在 SVG 里（ISO 模板 + EditableTexts 赋值）
    let svgTxt = '';
    try { svgTxt = fs.readFileSync(String(tdSvgInfo.path), 'utf8'); } catch { /* 断言会抓到 */ }
    expect('techdraw.svg.title', svgTxt.includes('E2EPart'), 'SVG 里没有回填的图名 E2EPart');
}
// 9h-1b) v2.11.0 P2：页面尺寸从模板推导——A3 横版模板 → page_w/page_h = 420×297（不再硬编码 297×210）
const tdA3Py = techDrawScript({ docName, objNames: ['Box203040'], views: ['front'], scale: null, fmt: 'svg', outPath: path.join(outDir, 'fc_td_a3_e2e.svg'), baseDir: '', templateName: 'ISO/A3_Landscape_TD.svg' });
const tdA3 = await rpcCall('execute_code', [tdA3Py, null, false], { timeoutMs: 90000 });
const tdA3Txt = execTextOf(tdA3);
const tdA3Info = tdParse(tdA3Txt);
say('techdraw_a3', tdA3Info ? { page_w: tdA3Info.page_w, page_h: tdA3Info.page_h, views: tdA3Info.views } : tdA3Txt.slice(0, 200));
expect('techdraw.a3.receipt', tdA3Info !== null, '没有 FC_TECHDRAW_JSON: ' + tdA3Txt.slice(0, 200));
if (tdA3Info) {
    expect('techdraw.a3.size', Math.abs(Number(tdA3Info.page_w) - 420) < 0.01 && Math.abs(Number(tdA3Info.page_h) - 297) < 0.01,
        'page_w/page_h=' + String(tdA3Info.page_w) + '×' + String(tdA3Info.page_h));
    let a3OnDisk = false;
    try { a3OnDisk = fs.statSync(String(tdA3Info.path)).size > 0; } catch { /* 断言会抓到 */ }
    expect('techdraw.a3.file', a3OnDisk, 'A3 SVG 不在盘上或为空: ' + String(tdA3Info.path));
}

// 9h-2) v0.10.1：TechDraw 导出后活动子窗口应自动切回 3D 视图 → 截图恢复（不再 RPC 返回空）
const shotAfterTd = await rpcCall('get_active_screenshot', ['Isometric', 480, 270, null, docName], { timeoutMs: 60000 });
const b64AfterTd = shotAfterTd.ok && typeof shotAfterTd.result === 'string' ? shotAfterTd.result.length : 0;
say('screenshot_after_techdraw', shotAfterTd.ok ? { b64len: b64AfterTd } : shotAfterTd);
expect('techdraw.restores_3d_view', b64AfterTd > 100,
    'b64len=' + String(b64AfterTd) + '（TechDraw 页仍占活动子窗口？）');

// 9h-3) v0.10.1：活动子窗口是图纸页时截图空 → activate3DViewScript 切回 3D → 截图恢复
const tdPage = tdSvgInfo ? String(tdSvgInfo.page) : (tdPdfInfo ? String(tdPdfInfo.page) : '');
if (tdPage) {
    const reopen = await rpcCall('execute_code', [
        'import FreeCAD, FreeCADGui',
        'vp = FreeCADGui.ActiveDocument.getObject(' + JSON.stringify(tdPage) + ')',
        'vp.doubleClicked()',
        'FreeCADGui.updateGui()',
        'print("PAGE_ACTIVE", type(FreeCADGui.activeView()).__name__)',
    ].join(NL), { timeoutMs: 30000 });
    const reopenTxt = execTextOf(reopen);
    say('page_active', reopenTxt.slice(0, 200));
    expect('page_active.doubleclicked', /PAGE_ACTIVE\s+MDIViewPagePy/.test(reopenTxt), reopenTxt.slice(0, 200));
    const shotEmpty = await rpcCall('get_active_screenshot', ['Isometric', 480, 270, null, docName], { timeoutMs: 60000 });
    expect('page_active.screenshot_empty', shotEmpty.ok && !shotEmpty.result,
        shotEmpty.ok ? 'b64len=' + String(shotEmpty.result ? shotEmpty.result.length : 0) : String(shotEmpty.error));
    const healR = await rpcCall('execute_code', [activate3DViewScript(), null, false], { timeoutMs: 30000 });
    const healTxt = execTextOf(healR);
    say('activate3d', healTxt.slice(0, 200));
    expect('activate3d.ok', healR.ok && healTxt.includes('FC_ACTIVATE3D_JSON') && healTxt.includes('"ok": true'),
        healTxt.slice(0, 200));
    const shotHealed = await rpcCall('get_active_screenshot', ['Isometric', 480, 270, null, docName], { timeoutMs: 60000 });
    const b64Healed = shotHealed.ok && typeof shotHealed.result === 'string' ? shotHealed.result.length : 0;
    say('screenshot_after_activate3d', shotHealed.ok ? { b64len: b64Healed } : shotHealed);
    expect('activate3d.screenshot_restored', b64Healed > 100, 'b64len=' + String(b64Healed));
}

// 9h-4) v0.11.0：TechDraw 尺寸标注 —— 给 tdSvg 的 front 视图加 DistanceX（Vertex0→Vertex2）= 20，
//       再用 fc_techdraw_export 的 page 参数复导出，SVG 文本里应出现尺寸文字 "20"。
if (tdSvgInfo && Array.isArray(tdSvgInfo.views) && tdSvgInfo.views.length > 0) {
    const dimPy = techDrawDimensionScript({
        docName,
        pageName: String(tdSvgInfo.page),
        viewName: String(tdSvgInfo.views[0]),
        type: 'DistanceX',
        refs: ['Vertex0', 'Vertex2'],
        label: 'E2EDimX',
    });
    const dimR = await rpcCall('execute_code', [dimPy, null, false], { timeoutMs: 60000 });
    const dimTxt = execTextOf(dimR);
    const dimJ = dimTxt.indexOf('FC_DIM_JSON');
    let dimInfo = null;
    if (dimJ >= 0) {
        try { dimInfo = JSON.parse(dimTxt.slice(dimJ + 'FC_DIM_JSON'.length).split(NL)[0]); } catch { /* 断言会抓到 */ }
    }
    say('dimension', dimInfo ? { name: dimInfo.name, type: dimInfo.type, value: dimInfo.value } : dimTxt.slice(0, 200));
    expect('dim.receipt', dimInfo !== null, '没有 FC_DIM_JSON: ' + dimTxt.slice(0, 200));
    if (dimInfo) {
        expect('dim.value', Math.abs(Number(dimInfo.value) - 20) < 0.01, 'value=' + String(dimInfo.value));
        expect('dim.type', dimInfo.type === 'DistanceX', 'type=' + String(dimInfo.type));
        expect('dim.text', String(dimInfo.text).includes('20'), 'text=' + String(dimInfo.text));
        expect('dim.position', Number.isFinite(Number(dimInfo.x)) && Number.isFinite(Number(dimInfo.y)),
            'x=' + String(dimInfo.x) + ' y=' + String(dimInfo.y));
    }
    // 复导出已有页面（page 参数）：不再新建页面，尺寸文字应进 SVG
    const dimSvgPath = path.join(outDir, 'fc_td_dim_e2e.svg');
    const reExp = await rpcCall('execute_code', [techDrawScript({
        docName, pageName: String(tdSvgInfo.page), fmt: 'svg', outPath: dimSvgPath, baseDir: '',
    }), null, false], { timeoutMs: 90000 });
    const reTxt = execTextOf(reExp);
    const reJ = reTxt.indexOf('FC_TECHDRAW_JSON');
    let reInfo = null;
    if (reJ >= 0) {
        try { reInfo = JSON.parse(reTxt.slice(reJ + 'FC_TECHDRAW_JSON'.length).split(NL)[0]); } catch { /* 断言会抓到 */ }
    }
    say('techdraw_reexport', reInfo ? { page: reInfo.page, bytes: reInfo.bytes } : reTxt.slice(0, 200));
    expect('dim.reexport.receipt', reInfo !== null, '没有 FC_TECHDRAW_JSON: ' + reTxt.slice(0, 200));
    if (reInfo) {
        expect('dim.reexport.same_page', reInfo.page === String(tdSvgInfo.page), 'page=' + String(reInfo.page));
        let dimSvgTxt = '';
        try { dimSvgTxt = fs.readFileSync(dimSvgPath, 'utf8'); } catch { /* 断言会抓到 */ }
        const texts = [...dimSvgTxt.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
        say('dim_svg_texts', texts);
        expect('dim.reexport.svg_text', texts.includes('20'), 'texts=' + JSON.stringify(texts));
    }
}

// 9j) v0.13.0：网格体检 + 修复 —— 造坏网格（删一面）→ fc_audit_mesh FAIL → fc_mesh_repair → PASS
const badMeshPy = [
    'import FreeCAD, Mesh, MeshPart',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'm = MeshPart.meshFromShape(Shape=d.getObject("Box203040").Shape, LinearDeflection=0.1, AngularDeflection=0.5, Relative=False)',
    'm.removeFacets([0])',
    'o = d.addObject("Mesh::Feature", "E2EBadMesh")',
    'o.Mesh = m',
    'd.recompute()',
    'print("BADMESH_READY", o.Name, o.Mesh.CountFacets, o.Mesh.isSolid())',
].join(NL);
const bmR = await rpcCall('execute_code', [badMeshPy, null, false], { timeoutMs: 60000 });
const bmTxt = execTextOf(bmR);
say('bad_mesh_setup', bmTxt.slice(0, 200));
expect('mesh.bad_setup', /BADMESH_READY E2EBadMesh 11 False/.test(bmTxt), bmTxt.slice(0, 200));

const parseMeshAudit = (txt) => {
    const i = txt.indexOf('FC_MESHAUDIT_JSON');
    if (i < 0) return null;
    try { return JSON.parse(txt.slice(i + 'FC_MESHAUDIT_JSON'.length).split(NL)[0]); } catch { return null; }
};

const audBadR = await rpcCall('execute_code', [meshAuditScript({ docName, objName: 'E2EBadMesh' }), null, false], { timeoutMs: 60000 });
const audBadTxt = execTextOf(audBadR);
const audBad = parseMeshAudit(audBadTxt);
say('mesh_audit_bad', audBad ? { verdict: audBad[0] && audBad[0].verdict, solid: audBad[0] && audBad[0].solid, facets: audBad[0] && audBad[0].facets } : audBadTxt.slice(0, 200));
expect('mesh.audit.bad.receipt', audBad !== null, '没有 FC_MESHAUDIT_JSON: ' + audBadTxt.slice(0, 200));
if (audBad && audBad.length) {
    expect('mesh.audit.bad.verdict', audBad[0].verdict === 'FAIL', 'verdict=' + String(audBad[0].verdict));
    expect('mesh.audit.bad.solid', audBad[0].solid === false, 'solid=' + String(audBad[0].solid));
    expect('mesh.audit.bad.facets', Number(audBad[0].facets) === 11, 'facets=' + String(audBad[0].facets));
}

// 正常件：Box203040 网格 → PASS
const audGoodR = await rpcCall('execute_code', [meshAuditScript({ docName, objName: 'Box203040' }), null, false], { timeoutMs: 60000 });
const audGood = parseMeshAudit(execTextOf(audGoodR));
say('mesh_audit_good', audGood ? { verdict: audGood[0] && audGood[0].verdict, solid: audGood[0] && audGood[0].solid } : 'null');
expect('mesh.audit.good.verdict', audGood !== null && audGood[0] && audGood[0].verdict === 'PASS', JSON.stringify(audGood).slice(0, 200));

// 修复 → 新 Mesh::Feature → after PASS → 复核
const repR = await rpcCall('execute_code', [meshRepairScript({ docName, objName: 'E2EBadMesh' }), null, false], { timeoutMs: 60000 });
const repTxt = execTextOf(repR);
const repJ = repTxt.indexOf('FC_MESHREPAIR_JSON');
let repInfo = null;
if (repJ >= 0) {
    try { repInfo = JSON.parse(repTxt.slice(repJ + 'FC_MESHREPAIR_JSON'.length).split(NL)[0]); } catch { /* 断言会抓到 */ }
}
say('mesh_repair', repInfo ? { name: repInfo.name, before: repInfo.before && repInfo.before.verdict, after: repInfo.after && repInfo.after.verdict } : repTxt.slice(0, 200));
expect('mesh.repair.receipt', repInfo !== null, '没有 FC_MESHREPAIR_JSON: ' + repTxt.slice(0, 200));
if (repInfo) {
    expect('mesh.repair.before_fail', repInfo.before && repInfo.before.verdict === 'FAIL', 'before=' + JSON.stringify(repInfo.before).slice(0, 100));
    expect('mesh.repair.after_pass', repInfo.after && repInfo.after.verdict === 'PASS', 'after=' + JSON.stringify(repInfo.after).slice(0, 100));
    expect('mesh.repair.name', typeof repInfo.name === 'string' && repInfo.name.length > 0, 'name=' + String(repInfo.name));
    const audAfterR = await rpcCall('execute_code', [meshAuditScript({ docName, objName: String(repInfo.name) }), null, false], { timeoutMs: 60000 });
    const audAfter = parseMeshAudit(execTextOf(audAfterR));
    say('mesh_audit_after', audAfter ? { verdict: audAfter[0] && audAfter[0].verdict } : 'null');
    expect('mesh.repair.audit_pass', audAfter !== null && audAfter[0] && audAfter[0].verdict === 'PASS', JSON.stringify(audAfter).slice(0, 200));
}

// 9k) v0.14.0：Sketcher 约束草图 —— create → rect(4 线) → 约束 → solve 0 / DoF 0 → set_datum → 面积断言
//     → 欠约束（删 DistanceY → DoF 1）→ 补回 → 过约束（冲突 DistanceX → solve -4）→ 删掉恢复。
const skName = 'E2ERect';
const parseSketch = (txt) => {
    const i = txt.indexOf('FC_SKETCH_JSON');
    if (i < 0) return null;
    try { return JSON.parse(txt.slice(i + 'FC_SKETCH_JSON'.length).split(NL)[0]); } catch { return null; }
};
const runSketch = async (opts) => {
    const r = await rpcCall('execute_code', [sketchScript(opts), null, false], { timeoutMs: 60000 });
    return execTextOf(r);
};

const skCreate = parseSketch(await runSketch({ action: 'create', docName, sketchName: skName }));
say('sketch_create', skCreate ? { sketch: skCreate.sketch, dof: skCreate.dof, geometry: skCreate.geometry_count } : 'null');
expect('sketch.create.receipt', skCreate !== null, '没有 FC_SKETCH_JSON');
if (skCreate) {
    expect('sketch.create.name', skCreate.sketch === skName, 'sketch=' + String(skCreate.sketch));
    expect('sketch.create.empty', skCreate.geometry_count === 0 && skCreate.dof === 0, 'geom=' + String(skCreate.geometry_count) + ' dof=' + String(skCreate.dof));
}

const skGeom = parseSketch(await runSketch({ action: 'add', docName, sketchName: skName, geometry: [{ type: 'rect', at: [0, 0], width: 20, height: 30 }] }));
say('sketch_geometry', skGeom ? { geometry: skGeom.geometry_count, dof: skGeom.dof, closed: skGeom.closed, area: skGeom.area } : 'null');
expect('sketch.add.geom.receipt', skGeom !== null, '没有 FC_SKETCH_JSON');
if (skGeom) {
    expect('sketch.add.geom.count', skGeom.geometry_count === 4, 'geometry_count=' + String(skGeom.geometry_count));
    expect('sketch.add.geom.dof', skGeom.dof === 16, 'dof=' + String(skGeom.dof));
    expect('sketch.add.geom.under', skGeom.solve === 0 && skGeom.fully_constrained === false, 'solve=' + String(skGeom.solve) + ' fc=' + String(skGeom.fully_constrained));
    expect('sketch.add.geom.closed_area', skGeom.closed === true && Math.abs(Number(skGeom.area) - 600) < 1e-6, 'area=' + String(skGeom.area));
}

// 11 条约束（命名写法经 sketchConstraintSpec → args）：4 角点 Coincident + 2 H + 2 V + 原点 + DistanceX 20 + DistanceY 30
const skCons = [
    { type: 'Coincident', a: [0, 2], b: [1, 1] },
    { type: 'Coincident', a: [1, 2], b: [2, 1] },
    { type: 'Coincident', a: [2, 2], b: [3, 1] },
    { type: 'Coincident', a: [3, 2], b: [0, 1] },
    { type: 'Horizontal', geo: 0 },
    { type: 'Horizontal', geo: 2 },
    { type: 'Vertical', geo: 1 },
    { type: 'Vertical', geo: 3 },
    { type: 'Coincident', a: [0, 1], b: [-1, 1] },
    { type: 'DistanceX', geo: 0, pos: 2, value: 20 },
    { type: 'DistanceY', geo: 1, pos: 2, value: 30 },
].map(sketchConstraintSpec);
const skFull = parseSketch(await runSketch({ action: 'add', docName, sketchName: skName, constraints: skCons }));
say('sketch_constrained', skFull ? { dof: skFull.dof, solve: skFull.solve, fc: skFull.fully_constrained, area: skFull.area, constraints: skFull.constraint_count } : 'null');
expect('sketch.constrain.receipt', skFull !== null, '没有 FC_SKETCH_JSON');
if (skFull) {
    expect('sketch.constrain.solve0', skFull.solve === 0, 'solve=' + String(skFull.solve));
    expect('sketch.constrain.dof0', skFull.dof === 0, 'dof=' + String(skFull.dof));
    expect('sketch.constrain.fc', skFull.fully_constrained === true, 'fully_constrained=' + String(skFull.fully_constrained));
    expect('sketch.constrain.area600', Math.abs(Number(skFull.area) - 600) < 1e-6, 'area=' + String(skFull.area));
    expect('sketch.constrain.count', skFull.constraint_count === 11, 'constraint_count=' + String(skFull.constraint_count));
}

// set_datum：DistanceX #9 20 → 40 → 面积 40×30=1200 → 改回 20 → 600
const skWide = parseSketch(await runSketch({ action: 'set_datum', docName, sketchName: skName, index: 9, value: 40 }));
say('sketch_set_datum', skWide ? { dof: skWide.dof, area: skWide.area, changed: skWide.changed } : 'null');
expect('sketch.set_datum.receipt', skWide !== null, '没有 FC_SKETCH_JSON');
if (skWide) {
    expect('sketch.set_datum.changed', skWide.changed && skWide.changed.index === 9 && skWide.changed.from === 20 && skWide.changed.to === 40, JSON.stringify(skWide.changed));
    expect('sketch.set_datum.area1200', Math.abs(Number(skWide.area) - 1200) < 1e-6, 'area=' + String(skWide.area));
    expect('sketch.set_datum.dof0', skWide.dof === 0 && skWide.fully_constrained === true, 'dof=' + String(skWide.dof));
}
const skBack = parseSketch(await runSketch({ action: 'set_datum', docName, sketchName: skName, index: 9, value: 20 }));
say('sketch_set_datum_back', skBack ? { area: skBack.area } : 'null');
expect('sketch.set_datum.back_area600', skBack !== null && Math.abs(Number(skBack.area) - 600) < 1e-6, 'area=' + String(skBack && skBack.area));

// 欠约束：删 DistanceY (#10) → DoF 1, solve 0, fully_constrained false
const skUnder = parseSketch(await runSketch({ action: 'delete_constraint', docName, sketchName: skName, index: 10 }));
say('sketch_under', skUnder ? { dof: skUnder.dof, solve: skUnder.solve, fc: skUnder.fully_constrained } : 'null');
expect('sketch.under.receipt', skUnder !== null, '没有 FC_SKETCH_JSON');
if (skUnder) {
    expect('sketch.under.dof1', skUnder.dof === 1, 'dof=' + String(skUnder.dof));
    expect('sketch.under.solve0', skUnder.solve === 0 && skUnder.fully_constrained === false, 'solve=' + String(skUnder.solve));
    expect('sketch.under.deleted', skUnder.deleted_constraint === 10, 'deleted=' + String(skUnder.deleted_constraint));
}

// 补回 DistanceY → DoF 0（顺带测命名写法的 name → 按名 set_datum）
const skHeight = parseSketch(await runSketch({ action: 'add', docName, sketchName: skName, constraints: [{ type: 'DistanceY', geo: 1, pos: 2, value: 30, name: 'height' }].map(sketchConstraintSpec) }));
say('sketch_readd_height', skHeight ? { dof: skHeight.dof, name: skHeight.constraints && skHeight.constraints[10] && skHeight.constraints[10].name } : 'null');
expect('sketch.readd.dof0', skHeight !== null && skHeight.dof === 0 && skHeight.fully_constrained === true, JSON.stringify(skHeight && { dof: skHeight.dof, fc: skHeight.fully_constrained }).slice(0, 200));

const skNamed = parseSketch(await runSketch({ action: 'set_datum', docName, sketchName: skName, index: 'height', value: '40 mm' }));
say('sketch_set_datum_named', skNamed ? { area: skNamed.area, changed: skNamed.changed } : 'null');
expect('sketch.set_datum.named', skNamed !== null && Math.abs(Number(skNamed.area) - 800) < 1e-6, 'area=' + String(skNamed && skNamed.area));
const skNamedBack = parseSketch(await runSketch({ action: 'set_datum', docName, sketchName: skName, index: 'height', value: '30 mm' }));
expect('sketch.set_datum.named_back', skNamedBack !== null && Math.abs(Number(skNamedBack.area) - 600) < 1e-6, 'area=' + String(skNamedBack && skNamedBack.area));

// 过约束：再加一条冲突 DistanceX = 25（index 11）→ solve -4，conflicting 0 基应为 [9, 11]
const skOver = parseSketch(await runSketch({ action: 'add', docName, sketchName: skName, constraints: [{ type: 'DistanceX', geo: 0, pos: 2, value: 25 }].map(sketchConstraintSpec) }));
say('sketch_over', skOver ? { solve: skOver.solve, dof: skOver.dof, conflicting: skOver.conflicting } : 'null');
expect('sketch.over.receipt', skOver !== null, '没有 FC_SKETCH_JSON');
if (skOver) {
    expect('sketch.over.solve', skOver.solve === -4, 'solve=' + String(skOver.solve));
    expect('sketch.over.conflicting', Array.isArray(skOver.conflicting) && skOver.conflicting.includes(9) && skOver.conflicting.includes(11), JSON.stringify(skOver.conflicting));
    expect('sketch.over.dof', skOver.dof < 0 || skOver.fully_constrained === false, 'dof=' + String(skOver.dof));
}

// 删掉冲突的 #11 → 恢复 solve 0 / DoF 0
const skRecover = parseSketch(await runSketch({ action: 'delete_constraint', docName, sketchName: skName, index: 11 }));
say('sketch_recover', skRecover ? { solve: skRecover.solve, dof: skRecover.dof, area: skRecover.area } : 'null');
expect('sketch.recover', skRecover !== null && skRecover.solve === 0 && skRecover.dof === 0 && skRecover.fully_constrained === true, JSON.stringify(skRecover && { solve: skRecover.solve, dof: skRecover.dof }).slice(0, 200));

// 9l) v0.15.0：Spreadsheet 参数表 —— create → set(cells + alias + 公式) → bind 对象属性 → 改单元格 → recompute → 体积断言
//     用独立的 ParamBox（不碰 Box203040，否则 10/10b 的 24000 体积断言会破）。
const pbName = 'E2EParamBox';
const parseSheet = (txt) => {
    const i = txt.indexOf('FC_SPREADSHEET_JSON');
    if (i < 0) return null;
    try { return JSON.parse(txt.slice(i + 'FC_SPREADSHEET_JSON'.length).split(NL)[0]); } catch { return null; }
};
const runSheet = async (opts) => {
    const r = await rpcCall('execute_code', [spreadsheetScript(opts), null, false], { timeoutMs: 60000 });
    return execTextOf(r);
};

// 建一个尺寸全由表驱动的 Box：Length ← Params.width，Width ← Params.depth，Height ← Params.height
const pbSetup = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.addObject("Part::Box", ' + JSON.stringify(pbName) + ')',
    'b.Length = 10; b.Width = 10; b.Height = 10',
    'd.recompute()',
    'print("PB_READY", b.Name, b.Shape.Volume)',
].join(NL);
const pbR = await rpcCall('execute_code', [pbSetup, null, false], { timeoutMs: 60000 });
const pbTxt = execTextOf(pbR);
const pbSetupM = pbTxt.match(/PB_READY E2EParamBox\s+([\d.]+)/);
say('param_box_setup', pbSetupM ? pbSetupM[1] : pbTxt.slice(0, 120));
expect('sheet.pb_setup', pbSetupM !== null && Math.abs(Number(pbSetupM[1]) - 1000) < 0.01, 'volume=' + (pbSetupM ? pbSetupM[1] : 'null'));

const shCreate = parseSheet(await runSheet({ action: 'create', docName, sheetName: 'Params' }));
say('sheet_create', shCreate ? { sheet: shCreate.sheet, cells: shCreate.cell_count } : 'null');
expect('sheet.create.receipt', shCreate !== null, '没有 FC_SPREADSHEET_JSON');
if (shCreate) {
    expect('sheet.create.name', shCreate.sheet === 'Params', 'sheet=' + String(shCreate.sheet));
    expect('sheet.create.empty', shCreate.cell_count === 0, 'cells=' + String(shCreate.cell_count));
}

const shSet = parseSheet(await runSheet({
    action: 'set', docName, sheetName: 'Params',
    cells: [
        { cell: 'A1', value: '20', alias: 'width' },
        { cell: 'B1', value: '30', alias: 'depth' },
        { cell: 'C1', value: '40', alias: 'height' },
    ],
}));
say('sheet_set', shSet ? { cells: shSet.cell_count, range: shSet.used_range, state: shSet.state } : 'null');
expect('sheet.set.receipt', shSet !== null, '没有 FC_SPREADSHEET_JSON');
if (shSet) {
    expect('sheet.set.count', shSet.cell_count === 3, 'cells=' + String(shSet.cell_count));
    expect('sheet.set.alias', shSet.cells && shSet.cells.some((c) => c.cell === 'A1' && c.alias === 'width'), JSON.stringify(shSet.cells).slice(0, 200));
    const a1 = shSet.cells && shSet.cells.find((c) => c.cell === 'A1');
    expect('sheet.set.value', a1 && Number(a1.value) === 20, 'A1=' + String(a1 && a1.value));
}

// bind 三个尺寸（用 alias 回退：expression 不给 → "<sheet>.<alias>"）
const shBindL = parseSheet(await runSheet({ action: 'bind', docName, sheetName: 'Params', object: pbName, property: 'Length', alias: 'width' }));
say('sheet_bind', shBindL ? { object: shBindL.object, property: shBindL.property, expression: shBindL.expression, value: shBindL.value } : 'null');
expect('sheet.bind.receipt', shBindL !== null, '没有 FC_SPREADSHEET_JSON');
if (shBindL) {
    expect('sheet.bind.expression', shBindL.expression === 'Params.width', 'expr=' + String(shBindL.expression));
    expect('sheet.bind.value', Number(shBindL.value) === 20, 'value=' + String(shBindL.value));
}
const shBindW = parseSheet(await runSheet({ action: 'bind', docName, sheetName: 'Params', object: pbName, property: 'Width', expression: 'Params.depth' }));
const shBindH = parseSheet(await runSheet({ action: 'bind', docName, sheetName: 'Params', object: pbName, property: 'Height', expression: 'Params.height' }));
say('sheet_bind_wh', shBindW ? { w: shBindW.value } : 'null', shBindH ? { h: shBindH.value } : 'null');
expect('sheet.bind.w', shBindW !== null && Number(shBindW.value) === 30, 'w=' + String(shBindW && shBindW.value));
expect('sheet.bind.h', shBindH !== null && Number(shBindH.value) === 40, 'h=' + String(shBindH && shBindH.value));

// status：expressions 引用清单应含 3 条
const shStatus = parseSheet(await runSheet({ action: 'status', docName, sheetName: 'Params' }));
say('sheet_status', shStatus ? { expressions: (shStatus.expressions || []).length } : 'null');
expect('sheet.status.expressions', shStatus !== null && Array.isArray(shStatus.expressions) && shStatus.expressions.length === 3, JSON.stringify(shStatus && shStatus.expressions).slice(0, 200));

// 改 width 20 → 50 → recompute → ParamBox 体积 = 50×30×40 = 60000
const shChange = parseSheet(await runSheet({ action: 'set', docName, sheetName: 'Params', cells: [{ cell: 'A1', value: '50' }] }));
say('sheet_change', shChange ? { state: shChange.state, errors: shChange.errors } : 'null');
const pbVol = await rpcCall('execute_code', ['import FreeCAD\nprint("PB_VOL", FreeCAD.getDocument(' + JSON.stringify(docName) + ').getObject(' + JSON.stringify(pbName) + ').Shape.Volume)'], { timeoutMs: 20000 });
const pbVolTxt = execTextOf(pbVol);
const pbVolM = pbVolTxt.match(/PB_VOL\s+([\d.]+)/);
say('param_box_volume', pbVolM ? pbVolM[1] : pbVolTxt.slice(0, 120));
expect('sheet.change.receipt', shChange !== null, '没有 FC_SPREADSHEET_JSON');
expect('sheet.change.volume', pbVolM !== null && Math.abs(Number(pbVolM[1]) - 60000) < 0.01, 'volume=' + (pbVolM ? pbVolM[1] : 'null'));

// unbind Length → clearExpression → 表达式引用从 3 → 2
const shUnbind = parseSheet(await runSheet({ action: 'unbind', docName, sheetName: 'Params', object: pbName, property: 'Length' }));
say('sheet_unbind', shUnbind ? { unbound: shUnbind.unbound, expressions: (shUnbind.expressions || []).length } : 'null');
expect('sheet.unbind', shUnbind !== null && shUnbind.unbound === true, JSON.stringify(shUnbind).slice(0, 150));

// 清理 ParamBox（保留 Box203040 给快照 / 恢复）
const pbClean = await rpcCall('execute_code', ['import FreeCAD\nd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')\nd.removeObject(' + JSON.stringify(pbName) + ')\nd.recompute()\nprint("PB_CLEANED", d.getObject(' + JSON.stringify(pbName) + ') is None)'], { timeoutMs: 20000 });
say('param_box_cleanup', execTextOf(pbClean).slice(0, 120));

// 9m) v0.16.0：PartDesign 特征树 —— create_body → 草图 → pad → pocket → fillet → solid-ok + 体积断言；失败回滚无残留。
//     用独立的 PdBody（不碰 Box203040）。草图用 fc_rt_do 建（PartDesign 的 profile 必须是 Sketcher::SketchObject）。
const pdBodyName = 'E2EPdBody';
const parsePd = (txt) => {
    const i = txt.indexOf('FC_PARTDESIGN_JSON');
    if (i < 0) return null;
    try { return JSON.parse(txt.slice(i + 'FC_PARTDESIGN_JSON'.length).split(NL)[0]); } catch { return null; }
};
const runPd = async (opts) => {
    const r = await rpcCall('execute_code', [partDesignScript(opts), null, false], { timeoutMs: 60000 });
    return execTextOf(r);
};

const pdBody = parsePd(await runPd({ action: 'create_body', docName, bodyName: pdBodyName }));
say('pd_create_body', pdBody ? { body: pdBody.body, created: pdBody.created } : 'null');
expect('pd.create_body.receipt', pdBody !== null, '没有 FC_PARTDESIGN_JSON');
if (pdBody) {
    expect('pd.create_body.name', pdBody.body === pdBodyName, 'body=' + String(pdBody.body));
    expect('pd.create_body.empty', pdBody.empty === true, 'empty=' + String(pdBody.empty));
}

// 草图：20×30 矩形（全约束）+ 一个 Ø10 圆孔草图（pocket 用）
const pdSketchPy = [
    'import FreeCAD, Part, Sketcher',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(pdBodyName) + ')',
    'sk = d.addObject("Sketcher::SketchObject", "PdRect")',
    'b.addObject(sk)',
    'for a, bb in [((0,0),(20,0)),((20,0),(20,30)),((20,30),(0,30)),((0,30),(0,0))]:',
    '    sk.addGeometry(Part.LineSegment(FreeCAD.Vector(a[0],a[1],0), FreeCAD.Vector(bb[0],bb[1],0)), False)',
    'for i in range(4):',
    '    sk.addConstraint(Sketcher.Constraint("Coincident", i, 2, (i+1)%4, 1))',
    'sk.addConstraint(Sketcher.Constraint("Coincident", 0, 1, -1, 1))',
    'sk.addConstraint(Sketcher.Constraint("DistanceX", 0, 2, 20.0))',
    'sk.addConstraint(Sketcher.Constraint("DistanceY", 1, 2, 30.0))',
    'sk2 = d.addObject("Sketcher::SketchObject", "PdHole")',
    'b.addObject(sk2)',
    'sk2.addGeometry(Part.Circle(FreeCAD.Vector(10,15,0), FreeCAD.Vector(0,0,1), 5), False)',
    'sk2.addConstraint(Sketcher.Constraint("Radius", 0, 5.0))',
    'sk2.addConstraint(Sketcher.Constraint("DistanceX", 0, 3, 10.0))',
    'sk2.addConstraint(Sketcher.Constraint("DistanceY", 0, 3, 15.0))',
    'd.recompute()',
    'print("PD_SKETCH_READY", sk.solve(), sk2.solve())',
].join(NL);
const pdSketchR = await rpcCall('execute_code', [pdSketchPy, null, false], { timeoutMs: 60000 });
const pdSketchTxt = execTextOf(pdSketchR);
say('pd_sketch_setup', pdSketchTxt.slice(0, 120));
expect('pd.sketch_setup', /PD_SKETCH_READY 0 0/.test(pdSketchTxt), pdSketchTxt.slice(0, 200));

// pad：20×30×10 = 6000
const pdPad = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdBodyName, feature: 'pad', profile: 'PdRect', length: 10 }));
say('pd_pad', pdPad ? { valid: pdPad.valid, solids: pdPad.solids, volume: pdPad.volume, feature: pdPad.feature } : 'null');
expect('pd.pad.receipt', pdPad !== null, '没有 FC_PARTDESIGN_JSON');
if (pdPad) {
    expect('pd.pad.valid', pdPad.valid === true && pdPad.solids === 1, JSON.stringify({ valid: pdPad.valid, solids: pdPad.solids }));
    expect('pd.pad.volume', Math.abs(Number(pdPad.volume) - 6000) < 0.01, 'volume=' + String(pdPad.volume));
    expect('pd.pad.feature', pdPad.feature === 'Pad' && pdPad.feature_type === 'PartDesign::Pad', 'feature=' + String(pdPad.feature));
}

// pocket：ThroughAll + reversed（草图在底面，材料在上方）→ 6000 − π·25·10 ≈ 5214.6
const pdPocket = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdBodyName, feature: 'pocket', profile: 'PdHole', type: 'ThroughAll', reversed: true }));
say('pd_pocket', pdPocket ? { valid: pdPocket.valid, volume: pdPocket.volume, feature: pdPocket.feature } : 'null');
expect('pd.pocket.receipt', pdPocket !== null, '没有 FC_PARTDESIGN_JSON');
if (pdPocket) {
    expect('pd.pocket.valid', pdPocket.valid === true && pdPocket.solids === 1, JSON.stringify({ valid: pdPocket.valid, solids: pdPocket.solids }));
    expect('pd.pocket.volume', Math.abs(Number(pdPocket.volume) - (6000 - Math.PI * 25 * 10)) < 0.01, 'volume=' + String(pdPocket.volume));
}

// fillet：UseAllEdges（不给 base）半径 2 → 体积变小但仍 valid
const pdFillet = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdBodyName, feature: 'fillet', radius: 2 }));
say('pd_fillet', pdFillet ? { valid: pdFillet.valid, volume: pdFillet.volume, feature: pdFillet.feature } : 'null');
expect('pd.fillet.receipt', pdFillet !== null, '没有 FC_PARTDESIGN_JSON');
if (pdFillet) {
    expect('pd.fillet.valid', pdFillet.valid === true && pdFillet.solids === 1, JSON.stringify({ valid: pdFillet.valid, solids: pdFillet.solids }));
    expect('pd.fillet.volume', pdFillet.volume !== null && Number(pdFillet.volume) < Number(pdPocket.volume), 'fillet=' + String(pdFillet.volume) + ' pocket=' + String(pdPocket && pdPocket.volume));
    expect('pd.fillet.feature', pdFillet.feature_type === 'PartDesign::Fillet', 'feature_type=' + String(pdFillet.feature_type));
}

// 失败回滚：open wire 草图 → pad 应失败（State Invalid）→ 事务回滚，无残留
const pdBadSketchPy = [
    'import FreeCAD, Part',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(pdBodyName) + ')',
    'sk = d.addObject("Sketcher::SketchObject", "PdOpen")',
    'b.addObject(sk)',
    'sk.addGeometry(Part.LineSegment(FreeCAD.Vector(0,0,0), FreeCAD.Vector(10,0,0)), False)',
    'sk.addGeometry(Part.LineSegment(FreeCAD.Vector(10,0,0), FreeCAD.Vector(10,10,0)), False)',
    'd.recompute()',
    'print("PD_BAD_READY", sk.Name)',
].join(NL);
const pdBadR = await rpcCall('execute_code', [pdBadSketchPy, null, false], { timeoutMs: 30000 });
say('pd_bad_sketch', execTextOf(pdBadR).slice(0, 100));
const pdBadTxt = await runPd({ action: 'add_feature', docName, bodyName: pdBodyName, feature: 'pad', profile: 'PdOpen', length: 5 });
say('pd_bad_pad', pdBadTxt.slice(0, 160));
expect('pd.rollback.err', pdBadTxt.includes('FC_PARTDESIGN_ERR') || pdBadTxt.includes('计算失败'), '没有错误回执: ' + pdBadTxt.slice(0, 160));
// 回滚后：没有 Pad00x 残留，体积仍是 fillet 后的值
const pdRollbackPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(pdBodyName) + ')',
    'leftover = [o.Name for o in d.Objects if o.TypeId.startswith("PartDesign::Pad") and o.Name not in ("Pad",)]',
    'print("PD_ROLLBACK", b.Shape.Volume, leftover)',
].join(NL);
const pdRollR = await rpcCall('execute_code', [pdRollbackPy, null, false], { timeoutMs: 30000 });
const pdRollTxt = execTextOf(pdRollR);
say('pd_rollback', pdRollTxt.slice(0, 160));
const pdRollM = pdRollTxt.match(/PD_ROLLBACK\s+([\d.]+)\s+\[(.*?)\]/);
expect('pd.rollback.no_residue', pdRollM !== null && pdRollM[2].trim() === '', '残留特征: ' + (pdRollM ? pdRollM[2] : pdRollTxt.slice(0, 120)));

// 清理 PdBody 及其子对象（removeObject(Body) 不会带走 Group 里的草图/特征——v2.0.0 实测）
const pdCleanPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'for n in ["E2EPdBody", "PdRect", "PdHole", "PdOpen", "Pad", "Pocket", "Fillet"]:',
    '    o = d.getObject(n)',
    '    if o is not None:',
    '        try: d.removeObject(n)',
    '        except Exception: pass',
    'd.recompute()',
    'left = [o.Name for o in d.Objects if o.Name in ("E2EPdBody", "PdRect", "PdHole", "PdOpen", "Pad", "Pocket", "Fillet")]',
    'print("PD_CLEANED", left)',
].join(NL);
const pdClean = await rpcCall('execute_code', [pdCleanPy, null, false], { timeoutMs: 30000 });
const pdCleanTxt = execTextOf(pdClean);
say('pd_cleanup', pdCleanTxt.slice(0, 140));
expect('pd.cleanup', /PD_CLEANED \[\]/.test(pdCleanTxt), pdCleanTxt.slice(0, 200));

// 9m-2) v2.0.0：pattern 间距语义 + chamfer 真实调用
//     Plate 60×10×10，孔 Ø4 在 (30,5)；pattern spacing=20 / occurrences=3 → 副本在 x=30,50,70。
//     x=70 的副本落在板外是 no-op（valid、体积不变）→ 只切 2 个孔：6000 − 2·π·2²·10 = 5748.6726。
//     若 spacing 被误当成 Extent 总跨度（Length=20 → 实际 pitch=10）→ 孔在 30,40,50 → 3 个孔 → 5623.0089（会被抓到）。
const pdPatBody = 'E2EPdPattern';
const pdPatSketchPy = [
    'import FreeCAD, Part, Sketcher',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.addObject("PartDesign::Body", ' + JSON.stringify(pdPatBody) + ')',
    'sk = d.addObject("Sketcher::SketchObject", "PdPatSk")',
    'b.addObject(sk)',
    'for a, bb in [((0,0),(60,0)),((60,0),(60,10)),((60,10),(0,10)),((0,10),(0,0))]:',
    '    sk.addGeometry(Part.LineSegment(FreeCAD.Vector(a[0],a[1],0), FreeCAD.Vector(bb[0],bb[1],0)), False)',
    'for i in range(4):',
    '    sk.addConstraint(Sketcher.Constraint("Coincident", i, 2, (i+1)%4, 1))',
    'sk.addConstraint(Sketcher.Constraint("Coincident", 0, 1, -1, 1))',
    'sk.addConstraint(Sketcher.Constraint("DistanceX", 0, 2, 60.0))',
    'sk.addConstraint(Sketcher.Constraint("DistanceY", 1, 2, 10.0))',
    'sk2 = d.addObject("Sketcher::SketchObject", "PdPatHole")',
    'b.addObject(sk2)',
    'sk2.addGeometry(Part.Circle(FreeCAD.Vector(30,5,0), FreeCAD.Vector(0,0,1), 2), False)',
    'sk2.addConstraint(Sketcher.Constraint("Radius", 0, 2.0))',
    'sk2.addConstraint(Sketcher.Constraint("DistanceX", 0, 3, 30.0))',
    'sk2.addConstraint(Sketcher.Constraint("DistanceY", 0, 3, 5.0))',
    'd.recompute()',
    'print("PD_PAT_SKETCH_READY", sk.solve(), sk2.solve())',
].join(NL);
const pdPatSketchR = await rpcCall('execute_code', [pdPatSketchPy, null, false], { timeoutMs: 60000 });
const pdPatSketchTxt = execTextOf(pdPatSketchR);
say('pd_pattern_sketch', pdPatSketchTxt.slice(0, 120));
expect('pd.pattern.sketch', /PD_PAT_SKETCH_READY 0 0/.test(pdPatSketchTxt), pdPatSketchTxt.slice(0, 200));

const pdPatPad = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdPatBody, feature: 'pad', featureName: 'PdPatPad', profile: 'PdPatSk', length: 10 }));
say('pd_pattern_pad', pdPatPad ? { valid: pdPatPad.valid, volume: pdPatPad.volume } : 'null');
expect('pd.pattern.pad', pdPatPad !== null && pdPatPad.valid === true && Math.abs(Number(pdPatPad.volume) - 6000) < 0.01, JSON.stringify(pdPatPad).slice(0, 200));

const pdPatPocket = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdPatBody, feature: 'pocket', featureName: 'PdPatHoleCut', profile: 'PdPatHole', type: 'ThroughAll', reversed: true }));
say('pd_pattern_pocket', pdPatPocket ? { valid: pdPatPocket.valid, volume: pdPatPocket.volume } : 'null');
expect('pd.pattern.pocket', pdPatPocket !== null && pdPatPocket.valid === true && Math.abs(Number(pdPatPocket.volume) - (6000 - Math.PI * 4 * 10)) < 0.01, JSON.stringify(pdPatPocket).slice(0, 200));

const pdPatPattern = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdPatBody, feature: 'pattern', featureName: 'PdPatLinear', originals: ['PdPatHoleCut'], spacing: 20, occurrences: 3 }));
say('pd_pattern', pdPatPattern ? { valid: pdPatPattern.valid, volume: pdPatPattern.volume, feature: pdPatPattern.feature } : 'null');
const pdPatExpected = 6000 - 2 * Math.PI * 4 * 10;
expect('pd.pattern.receipt', pdPatPattern !== null && pdPatPattern.valid === true && pdPatPattern.feature_type === 'PartDesign::LinearPattern', JSON.stringify(pdPatPattern).slice(0, 200));
if (pdPatPattern)
    expect('pd.pattern.spacing_semantics', Math.abs(Number(pdPatPattern.volume) - pdPatExpected) < 0.01, 'volume=' + String(pdPatPattern.volume) + ' expected=' + String(pdPatExpected) + '（spacing 被当成总跨度？）');
// 直接读 pattern 的 Spacings，锁住「相邻间距」语义
const pdPatPropsPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'p = d.getObject("PdPatLinear")',
    'print("PD_PATTERN_PROPS", [round(float(v), 3) for v in p.Spacings])',
].join(NL);
const pdPatPropsTxt = execTextOf(await rpcCall('execute_code', [pdPatPropsPy, null, false], { timeoutMs: 30000 }));
say('pd_pattern_props', pdPatPropsTxt.slice(0, 140));
expect('pd.pattern.spacings', /PD_PATTERN_PROPS \[20\.0, 20\.0\]/.test(pdPatPropsTxt), pdPatPropsTxt.slice(0, 200));

// 9m-3) v2.8.0：PolarPattern 圆周阵列 —— 圆盘 Ø80×10 + 孔 Ø8 在 (30,0) → pattern angle=360 / occurrences=4。
//      FreeCAD 26.3 实测：Angle=360 时按 occurrences 均布（0°/90°/180°/270°）→ 共 4 孔。
//      体积 = π·40²·10 − 4·π·4²·10 = 48254.863（独立真源：解析几何）。
const pdPolarBody = 'E2EPdPolar';
const pdPolarSketchPy = [
    'import FreeCAD, Part, Sketcher',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.addObject("PartDesign::Body", ' + JSON.stringify(pdPolarBody) + ')',
    'sk = d.addObject("Sketcher::SketchObject", "PdPolSk")',
    'b.addObject(sk)',
    'sk.addGeometry(Part.Circle(FreeCAD.Vector(0,0,0), FreeCAD.Vector(0,0,1), 40), False)',
    'sk.addConstraint(Sketcher.Constraint("Radius", 0, 40.0))',
    'sk2 = d.addObject("Sketcher::SketchObject", "PdPolHole")',
    'b.addObject(sk2)',
    'sk2.addGeometry(Part.Circle(FreeCAD.Vector(30,0,0), FreeCAD.Vector(0,0,1), 4), False)',
    'sk2.addConstraint(Sketcher.Constraint("Radius", 0, 4.0))',
    'sk2.addConstraint(Sketcher.Constraint("DistanceX", 0, 3, 30.0))',
    'd.recompute()',
    'print("PD_POL_SKETCH_READY", sk.solve(), sk2.solve())',
].join(NL);
const pdPolarSketchTxt = execTextOf(await rpcCall('execute_code', [pdPolarSketchPy, null, false], { timeoutMs: 60000 }));
say('pd_polar_sketch', pdPolarSketchTxt.slice(0, 120));
expect('pd.polar.sketch', /PD_POL_SKETCH_READY 0 0/.test(pdPolarSketchTxt), pdPolarSketchTxt.slice(0, 200));

const pdPolPad = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdPolarBody, feature: 'pad', featureName: 'PdPolPad', profile: 'PdPolSk', length: 10 }));
say('pd_polar_pad', pdPolPad ? { valid: pdPolPad.valid, volume: pdPolPad.volume } : 'null');
expect('pd.polar.pad', pdPolPad !== null && pdPolPad.valid === true && Math.abs(Number(pdPolPad.volume) - Math.PI * 1600 * 10) < 0.01, JSON.stringify(pdPolPad).slice(0, 200));

const pdPolPocket = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdPolarBody, feature: 'pocket', featureName: 'PdPolCut', profile: 'PdPolHole', type: 'ThroughAll', reversed: true }));
say('pd_polar_pocket', pdPolPocket ? { valid: pdPolPocket.valid, volume: pdPolPocket.volume } : 'null');
expect('pd.polar.pocket', pdPolPocket !== null && pdPolPocket.valid === true && Math.abs(Number(pdPolPocket.volume) - (Math.PI * 1600 * 10 - Math.PI * 16 * 10)) < 0.01, JSON.stringify(pdPolPocket).slice(0, 200));

const pdPolPattern = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdPolarBody, feature: 'pattern', featureName: 'PdPolPolar', patternKind: 'polar', originals: ['PdPolCut'], angle: 360, occurrences: 4 }));
say('pd_polar', pdPolPattern ? { valid: pdPolPattern.valid, volume: pdPolPattern.volume, feature: pdPolPattern.feature } : 'null');
const pdPolExpected = Math.PI * 1600 * 10 - 4 * Math.PI * 16 * 10;
expect('pd.polar.receipt', pdPolPattern !== null && pdPolPattern.valid === true && pdPolPattern.feature_type === 'PartDesign::PolarPattern', JSON.stringify(pdPolPattern).slice(0, 200));
if (pdPolPattern)
    expect('pd.polar.volume', Math.abs(Number(pdPolPattern.volume) - pdPolExpected) < 0.01, 'volume=' + String(pdPolPattern.volume) + ' expected=' + String(pdPolExpected) + '（360° 均布语义错？）');
// 直接读 PolarPattern 的 Angle / Occurrences / Mode，锁住语义
const pdPolPropsPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'p = d.getObject("PdPolPolar")',
    'print("PD_POL_PROPS", float(p.Angle), int(p.Occurrences), str(p.Mode))',
].join(NL);
const pdPolPropsTxt = execTextOf(await rpcCall('execute_code', [pdPolPropsPy, null, false], { timeoutMs: 30000 }));
say('pd_polar_props', pdPolPropsTxt.slice(0, 140));
expect('pd.polar.props', /PD_POL_PROPS 360\.0 4 Extent/.test(pdPolPropsTxt), pdPolPropsTxt.slice(0, 200));

// chamfer 真实调用：20×10×10 板 → UseAllEdges size=1 → valid、体积变小
const pdChBody = 'E2EPdChamfer';
const pdChSketchPy = [
    'import FreeCAD, Part, Sketcher',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.addObject("PartDesign::Body", ' + JSON.stringify(pdChBody) + ')',
    'sk = d.addObject("Sketcher::SketchObject", "PdChSk")',
    'b.addObject(sk)',
    'for a, bb in [((0,0),(20,0)),((20,0),(20,10)),((20,10),(0,10)),((0,10),(0,0))]:',
    '    sk.addGeometry(Part.LineSegment(FreeCAD.Vector(a[0],a[1],0), FreeCAD.Vector(bb[0],bb[1],0)), False)',
    'for i in range(4):',
    '    sk.addConstraint(Sketcher.Constraint("Coincident", i, 2, (i+1)%4, 1))',
    'sk.addConstraint(Sketcher.Constraint("Coincident", 0, 1, -1, 1))',
    'sk.addConstraint(Sketcher.Constraint("DistanceX", 0, 2, 20.0))',
    'sk.addConstraint(Sketcher.Constraint("DistanceY", 1, 2, 10.0))',
    'd.recompute()',
    'print("PD_CH_SKETCH_READY", sk.solve())',
].join(NL);
const pdChSketchTxt = execTextOf(await rpcCall('execute_code', [pdChSketchPy, null, false], { timeoutMs: 60000 }));
say('pd_chamfer_sketch', pdChSketchTxt.slice(0, 120));
expect('pd.chamfer.sketch', /PD_CH_SKETCH_READY 0/.test(pdChSketchTxt), pdChSketchTxt.slice(0, 200));
const pdChPad = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdChBody, feature: 'pad', featureName: 'PdChPad', profile: 'PdChSk', length: 10 }));
say('pd_chamfer_pad', pdChPad ? { valid: pdChPad.valid, volume: pdChPad.volume } : 'null');
expect('pd.chamfer.pad', pdChPad !== null && pdChPad.valid === true && Math.abs(Number(pdChPad.volume) - 2000) < 0.01, JSON.stringify(pdChPad).slice(0, 200));
const pdChamfer = parsePd(await runPd({ action: 'add_feature', docName, bodyName: pdChBody, feature: 'chamfer', featureName: 'PdChamfer', size: 1 }));
say('pd_chamfer', pdChamfer ? { valid: pdChamfer.valid, volume: pdChamfer.volume, feature: pdChamfer.feature } : 'null');
expect('pd.chamfer.receipt', pdChamfer !== null && pdChamfer.valid === true && pdChamfer.feature_type === 'PartDesign::Chamfer', JSON.stringify(pdChamfer).slice(0, 200));
if (pdChamfer)
    expect('pd.chamfer.volume', pdChamfer.volume !== null && Number(pdChamfer.volume) < 2000 && Number(pdChamfer.volume) > 1800, 'chamfer volume=' + String(pdChamfer.volume));

// 清理 pattern / chamfer 的 Body 及子对象
const pdExtraCleanPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'for n in ["E2EPdPattern", "E2EPdChamfer", "PdPatSk", "PdPatHole", "PdPatPad", "PdPatHoleCut", "PdPatLinear", "PdChSk", "PdChPad", "PdChamfer", "E2EPdPolar", "PdPolSk", "PdPolHole", "PdPolPad", "PdPolCut", "PdPolPolar"]:',
    '    o = d.getObject(n)',
    '    if o is not None:',
    '        try: d.removeObject(n)',
    '        except Exception: pass',
    'd.recompute()',
    'left = [o.Name for o in d.Objects if o.Name in ("E2EPdPattern", "E2EPdChamfer", "PdPatSk", "PdPatHole", "PdPatPad", "PdPatHoleCut", "PdPatLinear", "PdChSk", "PdChPad", "PdChamfer", "E2EPdPolar", "PdPolSk", "PdPolHole", "PdPolPad", "PdPolCut", "PdPolPolar")]',
    'print("PD_EXTRA_CLEANED", left)',
].join(NL);
const pdExtraCleanTxt = execTextOf(await rpcCall('execute_code', [pdExtraCleanPy, null, false], { timeoutMs: 30000 }));
say('pd_extra_cleanup', pdExtraCleanTxt.slice(0, 140));
expect('pd.extra_cleanup', /PD_EXTRA_CLEANED \[\]/.test(pdExtraCleanTxt), pdExtraCleanTxt.slice(0, 200));

// 12) v1.0 → v2.0：端到端交付包验收（法兰盘）——走工具包装层（createToolSpecs + execute）：
//     ① 参数化建模：fc_spreadsheet 建参数表 → fc_sketch 约束草图 → fc_partdesign Pad/Pocket → fc_rt_do 圆周阵列
//     ② 改参数（outer_d 80→100）→ 重算 → 体积断言（解析值）→ 改回 80
//     ③ 质量门：fc_audit Body solid-ok + fc_audit_mesh PASS
//     ④ 制造文件：fc_export STEP + STL 两件套（path / bytes / md5）
const flangeName = 'E2EFlange';
const flangeSheetName = 'FlangeParams';
const flangeSketchOuter = 'FlOuter';
const flangeSketchBore = 'FlBore';
const flangeSketchBolt = 'FlBolt';

// 清理上次失败残留（按依赖顺序：pattern / pocket / pad / sketch / sheet / body）
const flCleanupPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'for n in ["FlBoltPattern", "FlBoltCut", "FlBoreCut", "FlPad", "FlBolt", "FlBore", "FlOuter", "FlangeParams", "E2EFlange"]:',
    '    o = d.getObject(n)',
    '    if o is not None:',
    '        try: d.removeObject(n)',
    '        except Exception: pass',
    'd.recompute()',
    'print("FLANGE_PRECLEAN", d.getObject("E2EFlange") is None)',
].join(NL);
say('flange_preclean', execTextOf(await rpcCall('execute_code', [flCleanupPy, null, false], { timeoutMs: 30000 })).slice(0, 120));

// ①-1 参数表：fc_spreadsheet create + set（cells + alias）
const flSheetCreate = await runTool('fc_spreadsheet', { action: 'create', doc_name: docName, sheet: flangeSheetName });
say('flange_sheet_create', flSheetCreate.slice(0, 120));
expect('flange.sheet_create', flSheetCreate.includes('✓ fc_spreadsheet') && flSheetCreate.includes('created'), flSheetCreate.slice(0, 200));
const flSheetSet = await runTool('fc_spreadsheet', {
    action: 'set', doc_name: docName, sheet: flangeSheetName,
    cells: [
        { cell: 'A1', value: '80', alias: 'outer_d' },
        { cell: 'B1', value: '10', alias: 'thickness' },
        { cell: 'C1', value: '20', alias: 'bore_d' },
        { cell: 'D1', value: '60', alias: 'pcd' },
        { cell: 'E1', value: '6', alias: 'bolt_d' },
    ],
});
say('flange_sheet_set', flSheetSet.slice(0, 160));
expect('flange.sheet_set', flSheetSet.includes('✓ fc_spreadsheet') && flSheetSet.includes('A1') && flSheetSet.includes('E1'), flSheetSet.slice(0, 200));

// ①-2 Body：fc_partdesign create_body
const flBodyText = await runTool('fc_partdesign', { action: 'create_body', doc_name: docName, body: flangeName });
say('flange_body', flBodyText.slice(0, 160));
expect('flange.body', flBodyText.includes('○ fc_partdesign') && flBodyText.includes('created') && flBodyText.includes('空 Body') && flBodyText.includes(flangeName), flBodyText.slice(0, 200));

// ①-3 外圆草图：fc_sketch create → 挂到 Body（fc_rt_do 小步骤）→ fc_sketch add → bind 半径
const flSkOuterCreate = await runTool('fc_sketch', { action: 'create', doc_name: docName, sketch: flangeSketchOuter });
say('flange_sketch_outer_create', flSkOuterCreate.slice(0, 160));
expect('flange.sketch_outer_create', flSkOuterCreate.includes('✓ fc_sketch') && flSkOuterCreate.includes(flangeSketchOuter), flSkOuterCreate.slice(0, 200));
const flAttachOuter = execTextOf(await rpcCall('execute_code', [[
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(flangeName) + ')',
    'sk = d.getObject(' + JSON.stringify(flangeSketchOuter) + ')',
    'b.addObject(sk)',
    'd.recompute()',
    'print("ATTACHED", sk.Name, b.Name)',
].join(NL), null, false], { timeoutMs: 30000 }));
say('flange_attach_outer', flAttachOuter.slice(0, 120));
expect('flange.attach_outer', /ATTACHED\s+FlOuter\s+E2EFlange/.test(flAttachOuter), flAttachOuter.slice(0, 200));
const flSkOuterAdd = await runTool('fc_sketch', {
    action: 'add', doc_name: docName, sketch: flangeSketchOuter,
    geometry: [{ type: 'circle', center: [0, 0], radius: 40 }],
    constraints: [
        { type: 'Radius', geo: 0, value: 40 },
        { type: 'Coincident', a: [0, 3], b: [-1, 1] },
    ],
});
say('flange_sketch_outer_add', flSkOuterAdd.slice(0, 200));
expect('flange.sketch_outer_add', flSkOuterAdd.includes('全约束') || flSkOuterAdd.includes('solve 0'), flSkOuterAdd.slice(0, 200));
const flBindOuter = await runTool('fc_spreadsheet', {
    action: 'bind', doc_name: docName, sheet: flangeSheetName,
    object: flangeSketchOuter, property: 'Constraints[0]', expression: 'FlangeParams.outer_d / 2',
});
say('flange_bind_outer', flBindOuter.slice(0, 160));
expect('flange.bind_outer', flBindOuter.includes('✓ fc_spreadsheet bind'), flBindOuter.slice(0, 200));

// ①-4 Pad：fc_partdesign add_feature pad → bind Length 到 thickness
const flPadText = await runTool('fc_partdesign', {
    action: 'add_feature', doc_name: docName, body: flangeName, feature: 'pad',
    feature_name: 'FlPad', profile: flangeSketchOuter, length: 10,
});
say('flange_pad', flPadText.slice(0, 200));
expect('flange.pad', flPadText.includes('✓ fc_partdesign') && flPadText.includes('valid true') && flPadText.includes('solid-ok'), flPadText.slice(0, 240));
const flBindPad = await runTool('fc_spreadsheet', {
    action: 'bind', doc_name: docName, sheet: flangeSheetName,
    object: 'FlPad', property: 'Length', expression: 'FlangeParams.thickness',
});
say('flange_bind_pad', flBindPad.slice(0, 160));
expect('flange.bind_pad', flBindPad.includes('✓ fc_spreadsheet bind'), flBindPad.slice(0, 200));

// ①-5 通孔草图 + Pocket：fc_sketch → attach → add → bind → fc_partdesign pocket(ThroughAll, reversed)
const flSkBoreCreate = await runTool('fc_sketch', { action: 'create', doc_name: docName, sketch: flangeSketchBore });
expect('flange.sketch_bore_create', flSkBoreCreate.includes('✓ fc_sketch'), flSkBoreCreate.slice(0, 160));
const flAttachBore = execTextOf(await rpcCall('execute_code', [[
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(flangeName) + ')',
    'b.addObject(d.getObject(' + JSON.stringify(flangeSketchBore) + '))',
    'd.recompute()',
    'print("ATTACHED_BORE")',
].join(NL), null, false], { timeoutMs: 30000 }));
expect('flange.attach_bore', flAttachBore.includes('ATTACHED_BORE'), flAttachBore.slice(0, 160));
const flSkBoreAdd = await runTool('fc_sketch', {
    action: 'add', doc_name: docName, sketch: flangeSketchBore,
    geometry: [{ type: 'circle', center: [0, 0], radius: 10 }],
    constraints: [
        { type: 'Radius', geo: 0, value: 10 },
        { type: 'Coincident', a: [0, 3], b: [-1, 1] },
    ],
});
say('flange_sketch_bore_add', flSkBoreAdd.slice(0, 160));
expect('flange.sketch_bore_add', flSkBoreAdd.includes('solve 0'), flSkBoreAdd.slice(0, 200));
const flBindBore = await runTool('fc_spreadsheet', {
    action: 'bind', doc_name: docName, sheet: flangeSheetName,
    object: flangeSketchBore, property: 'Constraints[0]', expression: 'FlangeParams.bore_d / 2',
});
expect('flange.bind_bore', flBindBore.includes('✓ fc_spreadsheet bind'), flBindBore.slice(0, 200));
const flBorePocket = await runTool('fc_partdesign', {
    action: 'add_feature', doc_name: docName, body: flangeName, feature: 'pocket',
    feature_name: 'FlBoreCut', profile: flangeSketchBore, type: 'ThroughAll', reversed: true,
});
say('flange_bore_pocket', flBorePocket.slice(0, 200));
expect('flange.bore_pocket', flBorePocket.includes('✓ fc_partdesign') && flBorePocket.includes('valid true'), flBorePocket.slice(0, 240));

// ①-6 螺栓孔草图 + Pocket
const flSkBoltCreate = await runTool('fc_sketch', { action: 'create', doc_name: docName, sketch: flangeSketchBolt });
expect('flange.sketch_bolt_create', flSkBoltCreate.includes('✓ fc_sketch'), flSkBoltCreate.slice(0, 160));
const flAttachBolt = execTextOf(await rpcCall('execute_code', [[
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(flangeName) + ')',
    'b.addObject(d.getObject(' + JSON.stringify(flangeSketchBolt) + '))',
    'd.recompute()',
    'print("ATTACHED_BOLT")',
].join(NL), null, false], { timeoutMs: 30000 }));
expect('flange.attach_bolt', flAttachBolt.includes('ATTACHED_BOLT'), flAttachBolt.slice(0, 160));
const flSkBoltAdd = await runTool('fc_sketch', {
    action: 'add', doc_name: docName, sketch: flangeSketchBolt,
    geometry: [{ type: 'circle', center: [30, 0], radius: 3 }],
    constraints: [
        { type: 'Radius', geo: 0, value: 3 },
        { type: 'DistanceX', geo: 0, pos: 3, value: 30 },
        { type: 'DistanceY', geo: 0, pos: 3, value: 0 },
    ],
});
say('flange_sketch_bolt_add', flSkBoltAdd.slice(0, 160));
expect('flange.sketch_bolt_add', flSkBoltAdd.includes('solve 0'), flSkBoltAdd.slice(0, 200));
const flBindBoltR = await runTool('fc_spreadsheet', {
    action: 'bind', doc_name: docName, sheet: flangeSheetName,
    object: flangeSketchBolt, property: 'Constraints[0]', expression: 'FlangeParams.bolt_d / 2',
});
expect('flange.bind_bolt_radius', flBindBoltR.includes('✓ fc_spreadsheet bind'), flBindBoltR.slice(0, 200));
const flBindBoltX = await runTool('fc_spreadsheet', {
    action: 'bind', doc_name: docName, sheet: flangeSheetName,
    object: flangeSketchBolt, property: 'Constraints[1]', expression: 'FlangeParams.pcd / 2',
});
expect('flange.bind_bolt_pcd', flBindBoltX.includes('✓ fc_spreadsheet bind'), flBindBoltX.slice(0, 200));
const flBoltPocket = await runTool('fc_partdesign', {
    action: 'add_feature', doc_name: docName, body: flangeName, feature: 'pocket',
    feature_name: 'FlBoltCut', profile: flangeSketchBolt, type: 'ThroughAll', reversed: true,
});
say('flange_bolt_pocket', flBoltPocket.slice(0, 200));
expect('flange.bolt_pocket', flBoltPocket.includes('✓ fc_partdesign') && flBoltPocket.includes('valid true'), flBoltPocket.slice(0, 240));

// ①-7 圆周阵列：v2.8.0 起 fc_partdesign pattern_kind=polar（PolarPattern）——法兰螺栓孔走工具层
const flPolarText = await runTool('fc_partdesign', {
    action: 'add_feature', doc_name: docName, body: flangeName, feature: 'pattern',
    feature_name: 'FlBoltPattern', pattern_kind: 'polar', originals: ['FlBoltCut'], angle: 360, occurrences: 4,
});
say('flange_polar', flPolarText.slice(0, 220));
expect('flange.polar', flPolarText.includes('✓ fc_partdesign') && flPolarText.includes('valid true') && flPolarText.includes('PartDesign::PolarPattern'), flPolarText.slice(0, 260));
// 体积断言（独立真源：解析几何 π·(40²−10²−4·3²)·10）
const flVolPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(flangeName) + ')',
    'v = b.Shape.Volume',
    'expected = 3.141592653589793 * (40**2 - 10**2 - 4*3**2) * 10',
    'print("FLANGE_READY", b.Shape.isValid(), len(b.Shape.Solids), round(v, 4), round(expected, 4), abs(v - expected) < 0.01)',
].join(NL);
const flReadyTxt = execTextOf(await rpcCall('execute_code', [flVolPy, null, false], { timeoutMs: 30000 }));
say('flange_build', flReadyTxt.slice(0, 220));
const flM = flReadyTxt.match(/FLANGE_READY\s+(\S+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)/);
expect('flange.build', flM !== null && flM[1] === 'True' && flM[2] === '1' && flM[5] === 'True', flReadyTxt.slice(0, 240));
if (flM) {
    expect('flange.volume', Math.abs(Number(flM[3]) - Number(flM[4])) < 0.01, 'volume=' + flM[3] + ' expected=' + flM[4]);
}

// ② 改参数：outer_d 80 → 100 → 重算 → 体积 = π·(50²−10²−4·3²)·10
const flChange = await runTool('fc_spreadsheet', { action: 'set', doc_name: docName, sheet: flangeSheetName, cells: [{ cell: 'A1', value: '100' }] });
say('flange_change', flChange.slice(0, 160));
expect('flange.change', flChange.includes('✓ fc_spreadsheet'), flChange.slice(0, 200));
const flChangedPy = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'b = d.getObject(' + JSON.stringify(flangeName) + ')',
    'v = b.Shape.Volume',
    'expected = 3.141592653589793 * (50**2 - 10**2 - 4*3**2) * 10',
    'print("FLANGE_CHANGED", b.Shape.isValid(), round(v, 4), round(expected, 4), abs(v - expected) < 0.01)',
].join(NL);
const flChangedTxt = await runTool('fc_rt_do', { code: flChangedPy });
say('flange_change_volume', flChangedTxt.slice(0, 160));
const flcM = flChangedTxt.match(/FLANGE_CHANGED\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)/);
expect('flange.change.valid', flcM !== null && flcM[1] === 'True' && flcM[4] === 'True', flChangedTxt.slice(0, 200));
if (flcM) {
    expect('flange.change.volume', Math.abs(Number(flcM[2]) - Number(flcM[3])) < 0.01, 'volume=' + flcM[2] + ' expected=' + flcM[3]);
}
// 改回 80，后面体检 / 导出用标准尺寸
const flRevert = await runTool('fc_spreadsheet', { action: 'set', doc_name: docName, sheet: flangeSheetName, cells: [{ cell: 'A1', value: '80' }] });
expect('flange.revert', flRevert.includes('✓ fc_spreadsheet'), flRevert.slice(0, 200));

// ③ 质量门：fc_audit Body solid-ok（E2EFlange）+ fc_audit_mesh PASS
const flAuditText = await runTool('fc_audit', {});
say('flange_audit', flAuditText.slice(0, 240));
expect('flange.audit.solid_ok', flAuditText.includes('E2EFlange [solid-ok]'), flAuditText.slice(0, 260));
const flMeshText = await runTool('fc_audit_mesh', { doc_name: docName, object: flangeName });
say('flange_mesh_audit', flMeshText.slice(0, 220));
expect('flange.mesh_audit.pass', flMeshText.includes('网格体检 PASS') && flMeshText.includes('E2EFlange'), flMeshText.slice(0, 240));

// ④ 制造文件：STEP + STL 两件套（path / bytes / md5）
const flStepPath = path.join(outDir, 'fc_flange_e2e.step');
const flStepRes = await e2eTool('fc_export').execute({ format: 'step', doc_name: docName, objects: flangeName, path: flStepPath }, {});
const flStepText = String(flStepRes.text ?? '');
say('flange_step', flStepText.slice(0, 200));
say('flange_step_verify', JSON.stringify(flStepRes.verify ?? null).slice(0, 350));
expect('flange.step.verify', flStepRes.verify && flStepRes.verify.ok === true,
    'verify=' + JSON.stringify(flStepRes.verify ?? null).slice(0, 300));
const flStepM = flStepText.match(/path: (.+)\r?\nbytes: (\d+) · md5: ([0-9a-f]{32})/);
expect('flange.step', flStepM !== null && Number(flStepM[2]) > 0 && flStepM[3].length === 32, flStepText.slice(0, 240));
if (flStepM) {
    let onDisk = false;
    try { onDisk = fs.statSync(flStepM[1].trim()).size > 0; } catch { /* 断言会抓到 */ }
    expect('flange.step.file', onDisk, 'STEP 不在盘上或为空: ' + flStepM[1]);
}

const flStlPath = path.join(outDir, 'fc_flange_e2e.stl');
const flStlRes = await e2eTool('fc_export').execute({ format: 'stl', doc_name: docName, objects: flangeName, path: flStlPath, linear_deflection: 0.1, angular_deflection: 0.5 }, {});
const flStlText = String(flStlRes.text ?? '');
say('flange_stl', flStlText.slice(0, 200));
expect('flange.stl.verify', flStlRes.verify && flStlRes.verify.ok === true,
    'verify=' + JSON.stringify(flStlRes.verify ?? null).slice(0, 300));
const flStlM = flStlText.match(/path: (.+)\r?\nbytes: (\d+) · md5: ([0-9a-f]{32})/);
expect('flange.stl', flStlM !== null && Number(flStlM[2]) > 0 && flStlM[3].length === 32, flStlText.slice(0, 240));
if (flStlM) {
    let onDisk = false;
    try { onDisk = fs.statSync(flStlM[1].trim()).size > 0; } catch { /* 断言会抓到 */ }
    expect('flange.stl.file', onDisk, 'STL 不在盘上或为空: ' + flStlM[1]);
}

// 清理法兰盘（保留 Box203040 给快照 / 恢复）
const flCleanup2Py = [
    'import FreeCAD',
    'd = FreeCAD.getDocument(' + JSON.stringify(docName) + ')',
    'for n in ["FlBoltPattern", "FlBoltCut", "FlBoreCut", "FlPad", "FlBolt", "FlBore", "FlOuter", "FlangeParams", "E2EFlange"]:',
    '    o = d.getObject(n)',
    '    if o is not None:',
    '        try: d.removeObject(n)',
    '        except Exception: pass',
    'd.recompute()',
    'left = [o.Name for o in d.Objects if o.Name.startswith("Fl") or o.Name == "FlangeParams"]',
    'print("FLANGE_CLEANED", d.getObject("E2EFlange") is None, left)',
].join(NL);
const flCleanTxt = execTextOf(await rpcCall('execute_code', [flCleanup2Py, null, false], { timeoutMs: 30000 }));
say('flange_cleanup', flCleanTxt.slice(0, 160));
expect('flange.cleanup', /FLANGE_CLEANED True \[\]/.test(flCleanTxt), flCleanTxt.slice(0, 200));

// 10) 快照：saveAs 到 tests/out/snapshots → 回执可解析 + 文件落盘 bytes>0
const snapDir = path.join(here, 'out', 'snapshots');
const snapR = await rpcCall('execute_code',
    [snapshotScript({ docName, label: 'e2e', baseDir: snapDir }), null, false],
    { timeoutMs: 60000 });
const snapTxt = execTextOf(snapR);
const sj = snapTxt.indexOf('FC_SNAPSHOT_JSON');
let snapInfo = null;
if (sj >= 0) {
    try {
        snapInfo = JSON.parse(snapTxt.slice(sj + 'FC_SNAPSHOT_JSON'.length).split(NL)[0]);
    }
    catch { /* 断言会抓到 */ }
}
say('snapshot', snapInfo ?? snapTxt.slice(0, 200));
expect('snapshot.receipt', snapInfo !== null, '没有 FC_SNAPSHOT_JSON: ' + snapTxt.slice(0, 200));
let snapPath = null;
if (snapInfo) {
    snapPath = String(snapInfo.path);
    expect('snapshot.bytes', Number(snapInfo.bytes) > 0, 'bytes=' + String(snapInfo.bytes));
    let onDisk = false;
    try {
        onDisk = fs.statSync(snapPath).size > 0;
    }
    catch { /* 断言会抓到 */ }
    expect('snapshot.file', onDisk, '文件不在盘上或为空: ' + snapPath);
}

// 10b) 恢复：关 fc_plugin_test、重开快照 → 重开文档里 Box203040 体积仍是 24000
if (snapPath) {
    const rest = await rpcCall('execute_code',
        [restoreScript({ snapPath, docName, baseDir: snapDir }), null, false],
        { timeoutMs: 60000 });
    const restTxt = execTextOf(rest);
    const rj = restTxt.indexOf('FC_RESTORE_JSON');
    let restInfo = null;
    if (rj >= 0) {
        try {
            restInfo = JSON.parse(restTxt.slice(rj + 'FC_RESTORE_JSON'.length).split(NL)[0]);
        }
        catch { /* 断言会抓到 */ }
    }
    say('restore', restInfo ?? restTxt.slice(0, 200));
    expect('restore.receipt', restInfo !== null, '没有 FC_RESTORE_JSON: ' + restTxt.slice(0, 200));
    if (restInfo && restInfo.opened) {
        const vol = await rpcCall('execute_code', [
            'import FreeCAD\nprint("REST_VOL", FreeCAD.getDocument(' + JSON.stringify(String(restInfo.opened)) +
            ').getObject("Box203040").Shape.Volume)',
        ], { timeoutMs: 20000 });
        const rv = execTextOf(vol).match(/REST_VOL\s+([\d.]+)/);
        expect('restore.volume', rv !== null && Math.abs(Number(rv[1]) - 24000) < 0.01,
            rv ? 'REST_VOL=' + rv[1] : '重开文档体积读不到: ' + execTextOf(vol).slice(0, 150));
    }
}

// 10c) v2.0.0：restore 安全快照失败 → 中止恢复，不关闭当前文档
const guardBlocker = path.join(outDir, 'restore_guard_blocker.txt');
fs.writeFileSync(guardBlocker, 'not a directory', 'utf8');
const rgSetup = await rpcCall('execute_code', ['import FreeCAD\nd = FreeCAD.newDocument("fc_restore_guard_probe")\nprint("RG_READY", d.Name)'], { timeoutMs: 15000 });
say('restore_guard_setup', execTextOf(rgSetup).slice(0, 100));
const rgR = await rpcCall('execute_code', [restoreScript({ snapPath, docName: 'fc_restore_guard_probe', baseDir: guardBlocker }), null, false], { timeoutMs: 60000 });
const rgTxt = execTextOf(rgR);
say('restore_guard', rgTxt.slice(0, 220));
expect('restore.guard_aborts', rgTxt.includes('FC_RESTORE_ERR') && rgTxt.includes('已中止恢复'), rgTxt.slice(0, 240));
const rgCheck = await rpcCall('execute_code', ['import FreeCAD\nprint("RG_STILL_OPEN", FreeCAD.getDocument("fc_restore_guard_probe") is not None)'], { timeoutMs: 15000 });
expect('restore.guard_not_closed', /RG_STILL_OPEN True/.test(execTextOf(rgCheck)), execTextOf(rgCheck).slice(0, 160));
await rpcCall('execute_code', ['import FreeCAD\nFreeCAD.closeDocument("fc_restore_guard_probe")\nprint("RG_CLOSED")'], { timeoutMs: 15000 });

// 10d) v2.13.0：真实 GUI e2e —— 参数化模板 → fc_deliver（audit → mesh → step/stl → manifest @2）→ 只读 verify
//      独立文档，避免主测试文档里的坏网格 / 临时对象影响交付审计。
const v212Doc = 'fc_plugin_test_v212';
const v212Dir = path.join(outDir, 'v212-e2e');
fs.rmSync(v212Dir, { recursive: true, force: true });
fs.mkdirSync(v212Dir, { recursive: true });
const v212Setup = await rpcCall('execute_code', [[
    'import FreeCAD',
    'try:',
    '    FreeCAD.closeDocument(' + JSON.stringify(v212Doc) + ')',
    'except Exception:',
    '    pass',
    'd = FreeCAD.newDocument(' + JSON.stringify(v212Doc) + ')',
    'd.recompute()',
    'print("V212_READY", d.Name)',
].join(NL), null, false], { timeoutMs: 15000 });
const v212SetupTxt = execTextOf(v212Setup);
say('v212_setup', v212SetupTxt.slice(0, 120));
expect('v212.setup', v212SetupTxt.includes('V212_READY ' + v212Doc), v212SetupTxt.slice(0, 200));

// 法兰模板：OD80 / ID30 / t10 / 4×Ø8 @ PCD60 → 1 solid / 4 特征 / 体积 41186.2797 mm³
const v212Flange = await e2eTool('fc_partdesign').execute({
    action: 'template', template: 'flange', doc_name: v212Doc, body: 'V212Flange',
    outer_dia: 80, inner_dia: 30, thickness: 10, bolt_count: 4, bolt_circle_dia: 60, bolt_dia: 8, timeout: 120,
}, {});
say('v212_template_flange', v212Flange.text.slice(0, 220));
expect('v212.template.flange.ok', v212Flange.ok === true && v212Flange.code === 'OK', v212Flange.text.slice(0, 240));
expect('v212.template.flange.result', /valid true/.test(v212Flange.text) && /solids 1/.test(v212Flange.text) &&
    /volume 41186\.2797/.test(v212Flange.text) && /template flange/.test(v212Flange.text), v212Flange.text.slice(0, 260));

// 交付包：audit → mesh → step + stl → manifest
const v212Deliver = await e2eTool('fc_deliver').execute({
    doc_name: v212Doc, objects: 'V212Flange', out_dir: v212Dir, name: 'v212_flange', formats: 'step,stl', timeout: 120,
}, {});
say('v212_deliver', v212Deliver.text.slice(0, 260));
expect('v212.deliver.ok', v212Deliver.ok === true && v212Deliver.code === 'DELIVER_PASS', v212Deliver.text.slice(0, 300));
const v212ManifestPath = path.join(v212Dir, 'v212_flange.manifest.json');
let v212Manifest = null;
try {
    v212Manifest = JSON.parse(fs.readFileSync(v212ManifestPath, 'utf8'));
} catch { /* 断言会抓到 */ }
expect('v212.deliver.manifest', v212Manifest !== null && v212Manifest.schema === 'dsh-freecad-plugin/deliver-manifest@2' &&
    v212Manifest.version === VERSION && v212Manifest.freecad_version === null && v212Manifest.status === 'delivered' && v212Manifest.doc === v212Doc &&
    Array.isArray(v212Manifest.objects) && v212Manifest.objects.length === 1 && v212Manifest.objects[0] === 'V212Flange' &&
    Array.isArray(v212Manifest.requested_formats) && v212Manifest.requested_formats.join(',') === 'step,stl' &&
    v212Manifest.params && v212Manifest.params.linear_deflection === 0.1 && v212Manifest.params.angular_deflection === 0.5,
    v212Manifest ? JSON.stringify({ schema: v212Manifest.schema, status: v212Manifest.status, objects: v212Manifest.objects }).slice(0, 240) : 'manifest 不存在');
expect('v212.deliver.audit', v212Manifest !== null && v212Manifest.audit && v212Manifest.audit.code === 'AUDIT_PASS',
    v212Manifest && v212Manifest.audit ? String(v212Manifest.audit.code) : 'null');
expect('v212.deliver.mesh', v212Manifest !== null && Array.isArray(v212Manifest.mesh) && v212Manifest.mesh.length === 1 &&
    v212Manifest.mesh[0].object === 'V212Flange' && v212Manifest.mesh[0].code === 'MESH_PASS',
    v212Manifest && v212Manifest.mesh ? JSON.stringify(v212Manifest.mesh.map((m) => ({ object: m.object, code: m.code }))).slice(0, 240) : 'null');
const v212Exports = v212Manifest && Array.isArray(v212Manifest.exports) ? v212Manifest.exports : [];
expect('v212.deliver.exports', v212Exports.length === 2 &&
    v212Exports.every((ex) => ['step', 'stl'].includes(ex.format) && ex.ok === true && ex.code === 'OK' &&
        Number(ex.bytes) > 0 && /^[0-9a-f]{32}$/.test(String(ex.md5)) && ex.verify && ex.verify.ok === true &&
        /^[0-9a-f]{64}$/.test(String(ex.sha256)) && ex.sha256 === sha256File(ex.path) &&
        typeof ex.path === 'string' && fs.existsSync(ex.path) && fs.statSync(ex.path).size === Number(ex.bytes)),
    JSON.stringify(v212Exports.map((ex) => ({ format: ex.format, code: ex.code, bytes: ex.bytes, verify: ex.verify && ex.verify.ok }))).slice(0, 320));
for (const fmt of ['step', 'stl'])
    expect('v212.deliver.file.' + fmt, fs.existsSync(path.join(v212Dir, 'v212_flange.' + fmt)), '缺少 ' + fmt + ' 产物');

// 只读校验：@2 交付包正向通过；复制一份并在副本上同长度篡改 → 哈希失败，原交付包不受影响。
const v213Verify = await e2eTool('fc_deliver_verify').execute({ manifest: v212ManifestPath }, {});
say('v213_verify_pass', v213Verify.text.slice(0, 220));
expect('v213.verify.pass', v213Verify.ok === true && v213Verify.code === 'DELIVER_VERIFY_PASS' &&
    v213Verify.report && v213Verify.report.ok === true && v213Verify.report.checked === 2 && v213Verify.report.schema === 'dsh-freecad-plugin/deliver-manifest@2',
    v213Verify.text.slice(0, 280));
const v213TamperDir = path.join(outDir, 'v213-verify-tamper');
fs.rmSync(v213TamperDir, { recursive: true, force: true });
fs.mkdirSync(v213TamperDir, { recursive: true });
const v213TamperManifestPath = path.join(v213TamperDir, 'v212_flange.manifest.json');
const v213TamperManifest = JSON.parse(fs.readFileSync(v212ManifestPath, 'utf8'));
v213TamperManifest.exports = v213TamperManifest.exports.map((ex) => {
    const copyPath = path.join(v213TamperDir, path.basename(ex.path));
    fs.copyFileSync(ex.path, copyPath);
    return { ...ex, path: copyPath };
});
fs.writeFileSync(v213TamperManifestPath, JSON.stringify(v213TamperManifest, null, 2));
const v213TamperStep = path.join(v213TamperDir, 'v212_flange.step');
const v213TamperBytes = fs.readFileSync(v213TamperStep);
const v213TamperModified = Buffer.from(v213TamperBytes);
v213TamperModified[0] = v213TamperModified[0] ^ 0x01;
fs.writeFileSync(v213TamperStep, v213TamperModified);
const v213VerifyBad = await e2eTool('fc_deliver_verify').execute({ manifest: v213TamperManifestPath }, {});
say('v213_verify_tamper', v213VerifyBad.text.slice(0, 220));
expect('v213.verify.tamper_fails', v213VerifyBad.ok === false && v213VerifyBad.code === 'DELIVER_VERIFY_FAILED' &&
    v213VerifyBad.report && v213VerifyBad.report.ok === false && v213VerifyBad.report.checked === 2 &&
    v213VerifyBad.report.errors.some((e) => e.reason === 'md5_mismatch') &&
    v213VerifyBad.report.errors.some((e) => e.reason === 'sha256_mismatch') &&
    !v213VerifyBad.report.errors.some((e) => e.reason === 'bytes_mismatch'),
    v213VerifyBad.text.slice(0, 300));

// 支架模板默认参数：60×40×40 / t6 / 2×Ø6 → 1 solid / 体积 26300.708 mm³
const v212Bracket = await e2eTool('fc_partdesign').execute({
    action: 'template', template: 'bracket', doc_name: v212Doc, body: 'V212Bracket', timeout: 120,
}, {});
say('v212_template_bracket', v212Bracket.text.slice(0, 220));
expect('v212.template.bracket.ok', v212Bracket.ok === true && v212Bracket.code === 'OK', v212Bracket.text.slice(0, 240));
expect('v212.template.bracket.result', /valid true/.test(v212Bracket.text) && /solids 1/.test(v212Bracket.text) &&
    /volume 26300\.708/.test(v212Bracket.text) && /template bracket/.test(v212Bracket.text), v212Bracket.text.slice(0, 260));

// v2.14.0：plate / standoff 模板真实体积断言（解析公式 ±0.01 mm³）。
const volOf = (text) => { const m = /volume ([\d.]+)/.exec(String(text)); return m ? Number(m[1]) : NaN; };
const assertTemplateVol = (name, text, expected) => {
    const v = volOf(text);
    expect(name, Number.isFinite(v) && Math.abs(v - expected) < 0.01, name + ': volume ' + String(v) + ' vs ' + String(expected));
};
const PI = Math.PI;
// plate 默认：80×60×6，四角 Ø6 孔（inset 8），无中心孔 → V = 80·60·6 − 4·(π/4·6²·6)
const v214Plate = await e2eTool('fc_partdesign').execute({
    action: 'template', template: 'plate', doc_name: v212Doc, body: 'V214Plate', timeout: 120,
}, {});
say('v214_template_plate', v214Plate.text.slice(0, 220));
expect('v214.template.plate.ok', v214Plate.ok === true && v214Plate.code === 'OK', v214Plate.text.slice(0, 240));
expect('v214.template.plate.solid', /valid true/.test(v214Plate.text) && /solids 1/.test(v214Plate.text) && /template plate/.test(v214Plate.text), v214Plate.text.slice(0, 260));
assertTemplateVol('v214.template.plate.volume', v214Plate.text, 80 * 60 * 6 - 4 * (PI / 4 * 36 * 6));
// plate 自定义 + 中心孔 Ø12：90×50×8，四角 Ø5（inset 10），中心孔 Ø12
const v214PlateB = await e2eTool('fc_partdesign').execute({
    action: 'template', template: 'plate', doc_name: v212Doc, body: 'V214PlateB', length: 90, width: 50, thickness: 8, hole_dia: 5, hole_inset: 10, center_bore_dia: 12, timeout: 120,
}, {});
say('v214_template_plate_bore', v214PlateB.text.slice(0, 220));
expect('v214.template.plate_bore.ok', v214PlateB.ok === true && v214PlateB.code === 'OK', v214PlateB.text.slice(0, 240));
assertTemplateVol('v214.template.plate_bore.volume', v214PlateB.text, 90 * 50 * 8 - 4 * (PI / 4 * 25 * 8) - (PI / 4 * 144 * 8));
// standoff 通孔（默认 od10 / id4 / h12）→ V = π/4·(10²−4²)·12
const v214Standoff = await e2eTool('fc_partdesign').execute({
    action: 'template', template: 'standoff', doc_name: v212Doc, body: 'V214Standoff', timeout: 120,
}, {});
say('v214_template_standoff', v214Standoff.text.slice(0, 220));
expect('v214.template.standoff.ok', v214Standoff.ok === true && v214Standoff.code === 'OK', v214Standoff.text.slice(0, 240));
assertTemplateVol('v214.template.standoff.volume', v214Standoff.text, PI / 4 * (100 - 16) * 12);
// standoff 实心（inner_dia=0）→ V = π/4·10²·12
const v214StandoffSolid = await e2eTool('fc_partdesign').execute({
    action: 'template', template: 'standoff', doc_name: v212Doc, body: 'V214StandoffSolid', inner_dia: 0, timeout: 120,
}, {});
say('v214_template_standoff_solid', v214StandoffSolid.text.slice(0, 220));
expect('v214.template.standoff_solid.ok', v214StandoffSolid.ok === true && v214StandoffSolid.code === 'OK', v214StandoffSolid.text.slice(0, 240));
assertTemplateVol('v214.template.standoff_solid.volume', v214StandoffSolid.text, PI / 4 * 100 * 12);

// v2.14.0：fc_deliver 可选工程图——法兰交付 PDF + SVG，manifest.drawing 两条 + 文件落盘 + verify 通过。
const v214DrawDir = path.join(outDir, 'v214-e2e-drawing');
fs.rmSync(v214DrawDir, { recursive: true, force: true });
fs.mkdirSync(v214DrawDir, { recursive: true });
const v214Drawn = await e2eTool('fc_deliver').execute({
    doc_name: v212Doc, objects: 'V212Flange', out_dir: v214DrawDir, name: 'v214_flange_drawn', formats: 'step', drawing_format: 'both', timeout: 120,
}, {});
say('v214_deliver_drawing', v214Drawn.text.slice(0, 260));
expect('v214.deliver.drawing.ok', v214Drawn.ok === true && v214Drawn.code === 'DELIVER_PASS', v214Drawn.text.slice(0, 300));
const v214DrawnManifestPath = path.join(v214DrawDir, 'v214_flange_drawn.manifest.json');
let v214DrawnManifest = null;
try { v214DrawnManifest = JSON.parse(fs.readFileSync(v214DrawnManifestPath, 'utf8')); } catch { /* 断言会抓 */ }
expect('v214.deliver.drawing.manifest', v214DrawnManifest !== null && Array.isArray(v214DrawnManifest.drawing) && v214DrawnManifest.drawing.length === 2 &&
    v214DrawnManifest.drawing.map((d) => d.format).join(',') === 'pdf,svg',
    v214DrawnManifest ? JSON.stringify(v214DrawnManifest.drawing.map((d) => ({ format: d.format, ok: d.ok, code: d.code }))).slice(0, 240) : 'manifest 不存在');
const v214DrawRecs = v214DrawnManifest && Array.isArray(v214DrawnManifest.drawing) ? v214DrawnManifest.drawing : [];
expect('v214.deliver.drawing.records', v214DrawRecs.length === 2 && v214DrawRecs.every((d) =>
    d.ok === true && d.code === 'OK' && d.verify === null && Number(d.bytes) > 0 &&
    /^[0-9a-f]{32}$/.test(String(d.md5)) && /^[0-9a-f]{64}$/.test(String(d.sha256)) && d.sha256 === sha256File(d.path) &&
    fs.existsSync(d.path) && fs.statSync(d.path).size === Number(d.bytes)),
    JSON.stringify(v214DrawRecs.map((d) => ({ format: d.format, ok: d.ok, bytes: d.bytes, verify: d.verify }))).slice(0, 320));
for (const ext of ['pdf', 'svg'])
    expect('v214.deliver.drawing.file.' + ext, fs.existsSync(path.join(v214DrawDir, 'v214_flange_drawn.drawing.' + ext)), '缺少 drawing ' + ext);
const v214DrawVerify = await e2eTool('fc_deliver_verify').execute({ manifest: v214DrawnManifestPath }, {});
say('v214_deliver_drawing_verify', v214DrawVerify.text.slice(0, 220));
expect('v214.deliver.drawing.verify', v214DrawVerify.ok === true && v214DrawVerify.code === 'DELIVER_VERIFY_PASS' &&
    v214DrawVerify.report && v214DrawVerify.report.ok === true && v214DrawVerify.report.checked === 3,
    v214DrawVerify.text.slice(0, 280));

// 13) v2.15.0：CAM 平面立铣（fc_cam）——face / pocket / profile + G-code 落盘 + 几何门负向。
const v215Doc = 'E2ECam';
const v215SetupPy = [
    'import FreeCAD, Part',
    'name = ' + JSON.stringify(v215Doc),
    'if name in FreeCAD.listDocuments(): FreeCAD.closeDocument(name)',
    'd = FreeCAD.newDocument(name)',
    'p = d.addObject("Part::Feature", "CamPart")',
    'p.Shape = Part.makeBox(40, 40, 20).cut(Part.makeBox(20, 20, 5, FreeCAD.Vector(10, 10, 15)))',
    'd.recompute()',
    'print("CAM_SETUP", d.Name, len(d.Objects))',
].join(NL);
const v215SetupTxt = execTextOf(await rpcCall('execute_code', [v215SetupPy, null, false], { timeoutMs: 60000 }));
say('v215_setup', v215SetupTxt.slice(0, 140));
expect('v215.setup', /CAM_SETUP\s+E2ECam/.test(v215SetupTxt), v215SetupTxt.slice(0, 200));
const v215Dir = path.join(outDir, 'v215-e2e-gcode');
fs.rmSync(v215Dir, { recursive: true, force: true });
fs.mkdirSync(v215Dir, { recursive: true });
const v215Face = await e2eTool('fc_cam').execute({
    op: 'face', doc_name: v215Doc, model: 'CamPart', depth: 2, tool_dia: 6,
    gcode_path: path.join(v215Dir, 'face.ngc'), timeout: 300,
}, {});
say('v215_face', v215Face.text.slice(0, 260));
expect('v215.face.ok', v215Face.ok === true && v215Face.code === 'CAM_PASS', v215Face.text.slice(0, 300));
expect('v215.face.commands', Number(resOf(v215Face).commands ?? 0) > 0, JSON.stringify(resOf(v215Face)).slice(0, 200));
expect('v215.face.z', Math.abs(Number(resOf(v215Face).path_bbox?.zmin ?? NaN) - 18) < 0.01, JSON.stringify(resOf(v215Face).path_bbox ?? null));
expect('v215.face.gcode', fs.existsSync(path.join(v215Dir, 'face.ngc')) && fs.statSync(path.join(v215Dir, 'face.ngc')).size > 0, 'face.ngc 缺失');
const v215Pocket = await e2eTool('fc_cam').execute({
    op: 'pocket', doc_name: v215Doc, model: 'CamPart', depth: 5, tool_dia: 6, stepover: 50,
    gcode_path: path.join(v215Dir, 'pocket.ngc'), timeout: 300,
}, {});
say('v215_pocket', v215Pocket.text.slice(0, 260));
expect('v215.pocket.ok', v215Pocket.ok === true && v215Pocket.code === 'CAM_PASS', v215Pocket.text.slice(0, 300));
expect('v215.pocket.faces', Array.isArray(resOf(v215Pocket).faces) && resOf(v215Pocket).faces.length >= 1, JSON.stringify(resOf(v215Pocket).faces ?? null));
expect('v215.pocket.gcode', fs.existsSync(path.join(v215Dir, 'pocket.ngc')), 'pocket.ngc 缺失');
const v215Profile = await e2eTool('fc_cam').execute({
    op: 'profile', doc_name: v215Doc, model: 'CamPart', depth: 10, tool_dia: 6, timeout: 300,
}, {});
say('v215_profile', v215Profile.text.slice(0, 260));
expect('v215.profile.ok', v215Profile.ok === true && v215Profile.code === 'CAM_PASS', v215Profile.text.slice(0, 300));
expect('v215.profile.nogcode', resOf(v215Profile).gcode === null, JSON.stringify(resOf(v215Profile).gcode ?? null));
// 几何门负向：pocket depth 15 → Z=5 无水平面 → CAM_FAILED(geometry)
const v215Bad = await e2eTool('fc_cam').execute({
    op: 'pocket', doc_name: v215Doc, model: 'CamPart', depth: 15, tool_dia: 6, timeout: 120,
}, {});
say('v215_bad_geometry', v215Bad.text.slice(0, 260));
expect('v215.bad_geometry', v215Bad.ok === false && v215Bad.code === 'CAM_FAILED' &&
    v215Bad.error?.details?.stage === 'geometry', v215Bad.text.slice(0, 300));
// 参数门负向
const v215Args = await e2eTool('fc_cam').execute({ op: 'surfacing', model: 'CamPart', depth: 1, tool_dia: 6 }, {});
expect('v215.bad_args', v215Args.ok === false && v215Args.code === 'INVALID_ARGS', v215Args.text.slice(0, 200));
await rpcCall('execute_code', ['import FreeCAD\nFreeCAD.closeDocument(' + JSON.stringify(v215Doc) + ')\nprint("CAM_CLOSED")'], { timeoutMs: 15000 });

await rpcCall('execute_code', ['import FreeCAD\nFreeCAD.closeDocument(' + JSON.stringify(v212Doc) + ')\nprint("V212_CLOSED")'], { timeoutMs: 15000 });

// 11) 收尾：再清一次测试文档（软失败；恢复后的文档名是快照文件名干，同样以 fc_plugin_test 开头）
const cleanup3 = await rpcCall('execute_code', [cleanupPy, null, false], { timeoutMs: 30000 });
say('cleanup_final', cleanup3.ok ? 'ok' : String(cleanup3.error));
finish();
