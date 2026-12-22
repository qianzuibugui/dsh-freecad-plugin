/**
 * v3.1.0 成果演示测试（2026-12-22 全量审查收口 · 三批改进）。
 *
 * 目的：把当天可无 FreeCAD 验证的成果逐条跑绿，作为「开发成功」的可复现证据。
 * 用 tests/_harness.mjs（当天新建的共享 harness）；跑法：node tests/v310-demo.mjs
 * 全绿输出 V310_DEMO_DONE；任何一条红 exit 1。
 *
 * 覆盖（对应 CHANGELOG [3.1.0]）：
 *   批1  修 fc_obj_get 静默失败（MAX_EXEC_TEXT 漏导入）· addon 目录数字排序 · 头注计数不变量
 *   批2  parseExecMarker 四态 + ERR JSON 载荷 · fc_export still_running · fcPrelude 公共前导
 *        · downHint RPC 失败路径修复 · 交付哈希流式化 · cam NaN 守卫 / STEPDOWN 零值
 *   批3  partdesign-args 模板校验 · 码表语义收敛（SCRIPT_FAILED / EXEC_FAILED）
 * 未在此演示（由既有测试面覆盖）：deliver 拆 stage（host.mjs 15 条编排断言）、
 * e2e SKIP 门（tests-split 已用 vm 沙箱验证）、CI 改动（workflow YAML 校验过）。
 */
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { t, ta, drainAsync, summarize } from './_harness.mjs';
import { createToolSpecs, TOOL_ORDER } from '../lib/tool-specs.js';
import { addonDirCandidates } from '../lib/launch.js';
import { parseExecMarker } from '../lib/tools/_shared.js';
import { createEnv } from '../lib/tools/_env.js';
import { fcPrelude, num as scriptNum } from '../lib/scripts/_shared.js';
import { camScript } from '../lib/scripts/cam.js';
import { assemblyScript } from '../lib/scripts/assembly.js';
import { enclosureScript } from '../lib/scripts/enclosure.js';
import { measureScript } from '../lib/scripts/measure.js';
import { md5File, sha256File } from '../lib/deliver-integrity.js';
import { validateTemplateParams } from '../lib/partdesign-args.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fakeCtx = { get: () => undefined };
const tool = (name, cfg) => createToolSpecs(fakeCtx, cfg).find((s) => s.spec.name === name).spec;

// ─────────────────────────── 批 1 ───────────────────────────

ta('批1-1 回归：fc_obj_get 成功路径返回 OK（MAX_EXEC_TEXT 漏导入曾必抛 TOOL_INTERNAL_ERROR）', async () => {
    const spec = tool('fc_obj_get', {
        rpcImpl: async (method) => method === 'get_object'
            ? { ok: true, result: { Name: 'Box', Label: 'Box', TypeId: 'Part::Box', Properties: { Length: { Value: 10 } }, Placement: null, Shape: null } }
            : { ok: true, result: { success: true, output: '' } },
    });
    const r = await spec.execute({ doc_name: 'Doc', obj_name: 'Box' }, {});
    assert.equal(r.ok, true, 'code=' + r.code);
    assert.equal(r.code, 'OK');
    assert.ok(String(r.text).includes('Box'));
});

ta('批1-2 回归：addon 目录候选按数字版本降序（v26 在 v9 前——字典序曾选错）', async () => {
    const root3 = mkdtempSync(path.join(os.tmpdir(), 'v310-demo-addon-'));
    try {
        mkdirSync(path.join(root3, 'FreeCAD', 'v9', 'Mod', 'FreeCADMCP'), { recursive: true });
        mkdirSync(path.join(root3, 'FreeCAD', 'v26-3', 'Mod', 'FreeCADMCP'), { recursive: true });
        const list = addonDirCandidates(root3);
        assert.ok(list[0].includes(path.join('v26-3', 'Mod')), 'first=' + list[0]);
        assert.ok(list[1].includes(path.join('v9', 'Mod')), 'second=' + list[1]);
    }
    finally {
        rmSync(root3, { recursive: true, force: true });
    }
});

t('批1-4 回归：工具面 40 个；入口头注不再写死过时计数（38/39/34 个工具）', () => {
    assert.equal(TOOL_ORDER.length, 40);
    const head = readFileSync(path.join(root, 'index.js'), 'utf8').split('\n').slice(0, 12).join('\n');
    assert.equal(/3[489]\s*个\s*fc_\*?\s*工具/.test(head), false, 'index.js 头注仍有写死计数');
});

// ─────────────────────────── 批 2 ───────────────────────────

t('批2-5 parseExecMarker 四态判别 + ERR JSON 载荷取 message（stage 加前缀）', () => {
    assert.deepEqual(parseExecMarker('x FC_AUDIT_JSON [1,2]\ny', 'FC_AUDIT_JSON', null), { state: 'json', value: [1, 2] });
    assert.equal(parseExecMarker('FC_X_JSON {oops', 'FC_X_JSON', null).state, 'parse_failed');
    assert.deepEqual(parseExecMarker('FC_X_ERR {"message":"boom"}', 'FC_X_JSON', 'FC_X_ERR'), { state: 'err', message: 'boom' });
    assert.deepEqual(parseExecMarker('FC_X_ERR {"stage":"bounds","message":"outside"}', 'FC_X_JSON', 'FC_X_ERR'),
        { state: 'err', message: '（bounds）outside' });
    // 旧文本载荷向后兼容（未迁移家族的尾巴）
    assert.deepEqual(parseExecMarker('FC_X_ERR 旧式错误', 'FC_X_JSON', 'FC_X_ERR'), { state: 'err', message: ' 旧式错误' });
    assert.deepEqual(parseExecMarker('nothing', 'FC_X_JSON', 'FC_X_ERR'), { state: 'none' });
});

ta('批2-5 回归：fc_export 超时会话仍 running → TIMEOUT_STILL_RUNNING + task_id（曾落 NO_RECEIPT）', async () => {
    const spec = tool('fc_export', {
        rpcImpl: async () => ({ ok: true, result: { success: false, mutation_outcome: 'still_running', task_id: 'task-42', error: 'caller timeout' } }),
    });
    const r = await spec.execute({ format: 'step' }, {});
    assert.equal(r.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(r.task_id, 'task-42');
});

t('批2-6 fcPrelude 三助手齐全；5 家族生成脚本以一行 wrapper 接入并走 _fc_err_out 尾巴', () => {
    const pre = fcPrelude().join('\n');
    for (const fn of ['def _fc_resolve_doc(docname, fail):', 'def _fc_err_out(marker, exc, fail):', 'def _fc_dry_run(doc, tmp_path, main):'])
        assert.ok(pre.includes(fn), fn);
    const cases = [
        [assemblyScript({ action: 'status' }), 'return _fc_resolve_doc(docname, _AsmFail)', '_fc_err_out("FC_ASSEMBLY_ERR", exc, _AsmFail)'],
        [enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 }), 'return _fc_resolve_doc(docname, _EncFail)', '_fc_err_out("FC_ENCLOSURE_ERR", exc, _EncFail)'],
        [measureScript({ action: 'distance', a: 'A', b: 'B' }), 'return _fc_resolve_doc(docname, _MsFail)', '_fc_err_out("FC_MEASURE_ERR", exc, _MsFail)'],
    ];
    for (const [py, wrapper, tail] of cases) {
        assert.ok(py.includes('def _fc_resolve_doc'), '缺公共前导');
        assert.ok(py.includes(wrapper), '缺 wrapper: ' + wrapper);
        assert.ok(py.includes(tail), '缺 ERR 尾巴: ' + tail);
    }
});

ta('批2-7 回归：RPC 失败回执带「修法: 确认 FreeCAD」提示（downHint 曾是字符串，调用必抛）', async () => {
    const spec = tool('fc_audit', {
        rpcImpl: async () => ({ ok: false, kind: 'connection', error: 'ECONNREFUSED' }),
    });
    const r = await spec.execute({}, {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'RPC_UNREACHABLE');
    assert.ok(String(r.text).includes('修法: 确认 FreeCAD'), 'text=' + String(r.text).slice(0, 120));
});

t('批2-7 downHint 是函数且调用时现读 host/port；scripts num 守卫 NaN→默认值', () => {
    const env = createEnv({}, {});
    assert.equal(typeof env.downHint, 'function');
    const hint = env.downHint();
    assert.ok(hint.includes('fc_health') && hint.includes('9875'));
    assert.equal(scriptNum(NaN, 900), 900);
    assert.equal(scriptNum(Infinity, 900), 900);
    assert.equal(scriptNum(0, 900), 0);
});

t('批2-7 回归：交付哈希流式化与标准摘要一致（4MB 分块 readSync）', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'v310-demo-hash-'));
    try {
        const buf = Buffer.from('dsh-freecad-plugin v3.1.0 demo payload\n'.repeat(5000));
        const f = path.join(tmp, 'payload.bin');
        writeFileSync(f, buf);
        assert.equal(md5File(f), createHash('md5').update(buf).digest('hex'));
        assert.equal(sha256File(f), createHash('sha256').update(buf).digest('hex'));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

t('批2-7 回归：cam 数值 NaN 守卫（TOOLDIA=0 而非 None）+ STEPDOWN 零值用 is not None', () => {
    const py = camScript({ op: 'face', model: 'P', toolDia: NaN, depth: 'abc', feedXY: undefined });
    assert.ok(py.includes('TOOLDIA = 0') && py.includes('DEPTH = 0') && py.includes('FEEDXY = 900'));
    assert.ok(py.includes('STEPDOWN if STEPDOWN is not None else DEPTH'));
    assert.equal(py.includes('STEPDOWN if STEPDOWN else'), false, '旧的真值判断应已移除');
});

// ─────────────────────────── 批 3 ───────────────────────────

t('批3-9 partdesign-args：flange 默认值 / plate 角孔与中心孔重叠拦截 / 未知模板拦截', () => {
    const f = validateTemplateParams('flange', {});
    assert.ok(f.params && f.params.outer_dia === 80 && f.params.bolt_count === 0);
    const plate = validateTemplateParams('plate', { length: 40, width: 30, hole_inset: 3, hole_dia: 6, center_bore_dia: 20 });
    assert.ok(plate.error && plate.error.includes('重叠'), String(plate.error));
    const unk = validateTemplateParams('banana', {});
    assert.ok(unk.error && unk.error.includes('action=template'));
});

ta('批3-9 码表收敛：mesh_repair 脚本错 → SCRIPT_FAILED；质量 FAIL 仍 MESH_FAIL', async () => {
    const mk = (message) => tool('fc_mesh_repair', {
        rpcImpl: async () => ({ ok: true, result: { success: true, message, output: '', error: '' } }),
    });
    const errR = await mk('FC_MESHREPAIR_ERR 模拟脚本崩溃').execute({ object: 'Box' }, {});
    assert.equal(errR.code, 'SCRIPT_FAILED', 'code=' + errR.code);
    const failR = await mk('FC_MESHREPAIR_JSON ' + JSON.stringify({
        name: 'Box_repaired', source: 'Part::Feature', steps: [],
        before: { verdict: 'FAIL', solid: false, facets: 10 },
        after: { verdict: 'FAIL', solid: false, facets: 10 },
    })).execute({ object: 'Box' }, {});
    assert.equal(failR.code, 'MESH_FAIL', 'code=' + failR.code);
});

ta('批3-9 码表收敛：fc_rt_job addon 业务失败 → EXEC_FAILED（RPC 已成功，曾误标 RPC_FAILED）', async () => {
    const spec = tool('fc_rt_job', {
        rpcImpl: async () => ({ ok: true, result: { success: false, error: 'no such job' } }),
    });
    const r = await spec.execute({ job_id: 'nope' }, {});
    assert.equal(r.code, 'EXEC_FAILED', 'code=' + r.code);
    assert.ok(String(r.text).includes('no such job'));
});

// ── 汇总 ──
await drainAsync();
summarize({ label: 'V310-DEMO', doneMarker: 'V310_DEMO_DONE' });