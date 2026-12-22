/**
 * dsh-freecad-plugin —— 工具族：CAM 平面立铣（cam，v2.15.0 P2）。
 *
 * fc_cam（第 40 个工具，写）：一次调用 = 建 Job + 平底刀 ToolController + 一个 2.5D op
 * （face / pocket / profile）+ recompute + 质量门（compute / bounds / post）+ 可选 G-code 落盘。
 * 「只关注平面立铣」：不做 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 转台（docs/PLAN-v2.15.md §0.3）。
 */
import { NL, T } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, resolveExecTimeout, ANY_SCHEMA, renderOne } from './_shared.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { validateCamArgs } from '../cam-args.js';
import { camScript } from '../scripts/cam.js';
import { isAbsolute, resolve } from 'node:path';

function fmtNum(n) {
    const v = Number(n);
    return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '?';
}

/** 成功回执的中文渲染（模型可见 text）。 */
export function formatCam(info) {
    const i = asRecord(info);
    const b = asRecord(i.path_bbox);
    const g = asRecord(i.gcode);
    const gates = asRecord(i.gates);
    const lines = [];
    lines.push('✓ fc_cam [' + String(i.op ?? '?') + '] · ' + String(i.model ?? '?'));
    lines.push('  job=' + String(i.job ?? '?') + ' · tool Ø' + fmtNum(i.tool_dia) +
        ' · depth ' + fmtNum(i.depth) + 'mm · stock_top ' + fmtNum(i.stock_top));
    lines.push('  toolpath: ' + String(i.commands ?? 0) + ' commands · cycle ' + fmtNum(i.cycle_time) + 's' +
        (Array.isArray(i.faces) && i.faces.length ? ' · faces=' + i.faces.join(',') : ''));
    lines.push('  bbox X[' + fmtNum(b.xmin) + ',' + fmtNum(b.xmax) + '] Y[' + fmtNum(b.ymin) + ',' +
        fmtNum(b.ymax) + '] Z[' + fmtNum(b.zmin) + ',' + fmtNum(b.zmax) + ']');
    lines.push('  gates: compute ' + (gates.compute === true ? '✓' : '✗') +
        ' · bounds ' + (gates.bounds === true ? '✓' : '✗') +
        ' · post ' + (gates.post === true ? '✓' : '—'));
    lines.push(g.path
        ? '  gcode: ' + String(g.processor) + ' → ' + String(g.path) + ' (' + String(g.bytes) + ' B)'
        : '  gcode: 未导出（未给 gcode_path）');
    return lines.join(NL);
}

export function registerCam(reg, env) {
    const { rpc, downHint, exportsDirCfg } = env;

    reg('fc-cam', {
        name: 'fc_cam',
        description: '【CAM 平面立铣 · 契约 op】2.5D 平底立铣刀：face 面铣 / pocket 型腔铣 / profile 轮廓铣；stock = model 包围盒；质量门 compute / bounds / post；可选 G-code 后处理落盘（post 默认 generic）。全过 CAM_PASS。timeout 秒。详见 docs/PLAN-v2.15.md。',
        parameters: {
            op: { type: 'string', description: 'face（面铣）/ pocket（型腔铣）/ profile（轮廓铣）——平面立铣 2.5D 三件套' },
            model: { type: 'string', description: '被加工对象名（pocket 底面 / profile 侧壁 / 包围盒 = stock 都从它取）' },
            depth: { type: 'number', description: '切削深度 mm（自 stock 顶面起，必填且为正）' },
            tool_dia: { type: 'number', description: '平底立铣刀直径 mm（必填且为正）' },
            tool_number: { type: 'number', description: '刀号（默认 1）' },
            stepover: { type: 'number', description: '步距 %（1–95；仅 face / pocket）' },
            stepdown: { type: 'number', description: '轴向每刀切深 mm（默认 = depth，单刀）' },
            side: { type: 'string', description: 'outside / inside（仅 profile，默认 outside）' },
            faces: { type: 'json', description: '显式面名数组覆盖自动选择（仅 pocket / profile，如 ["Face5"]）' },
            feed_xy: { type: 'number', description: 'XY 进给 mm/min（默认 900）' },
            feed_z: { type: 'number', description: 'Z 进给 mm/min（默认 450）' },
            rapid_xy: { type: 'number', description: 'XY 快移 mm/min（默认 3000）' },
            rapid_z: { type: 'number', description: 'Z 快移 mm/min（默认 1500）' },
            spindle: { type: 'number', description: '主轴转速 rpm（默认 6000）' },
            spindle_dir: { type: 'string', description: 'cw / ccw（默认 cw）' },
            post: { type: 'string', description: '后处理器名（默认 generic；存在性由脚本端校验，失败 CAM_FAILED(post)）' },
            gcode_path: { type: 'string', description: 'G-code 落盘路径（相对路径按 config.exportsDir 解析；不给 = 只算刀路不写文件）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            job_name: { type: 'string', description: 'Job 名（默认 Job_<model>_<op>，重名自动加后缀）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.do,
        async execute(args) {
            const v = validateCamArgs(args);
            if (v.error)
                return invalidArgs(v.error);
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            let gcodePath = v.value.gcodePath;
            if (gcodePath && !isAbsolute(gcodePath)) {
                const base = typeof exportsDirCfg === 'function' ? exportsDirCfg() : exportsDirCfg;
                gcodePath = resolve(base && String(base).trim() ? String(base) : process.cwd(), gcodePath);
            }
            const py = camScript({
                ...v.value,
                gcodePath,
                docName: args.doc_name ? String(args.doc_name) : null,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_cam 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_cam', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_CAM_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_CAM_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ fc_cam 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                return ok('CAM_PASS', formatCam(info), { result: info });
            }
            const eIdx = fullText.indexOf('FC_CAM_ERR');
            if (eIdx >= 0) {
                let err;
                try {
                    err = asRecord(JSON.parse(fullText.slice(eIdx + 'FC_CAM_ERR'.length).split(NL)[0]));
                }
                catch {
                    err = { stage: 'script', message: fullText.slice(eIdx + 'FC_CAM_ERR'.length).split(NL)[0] };
                }
                const stage = String(err.stage ?? '?');
                return fail('CAM_FAILED',
                    '✗ fc_cam 失败（' + stage + '）：' + String(err.message ?? ''),
                    { details: { stage } });
            }
            return fail('NO_RECEIPT', '✗ fc_cam 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
