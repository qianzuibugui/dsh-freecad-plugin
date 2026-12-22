/**
 * dsh-freecad-plugin —— 工具族：PartDesign 特征树（partdesign）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne, parseExecMarker } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { validateTemplateParams } from '../partdesign-args.js';
import { partDesignScript } from '../scripts/partdesign.js';

export function registerPartdesign(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 30) fc_partdesign ───────────────────────────
    reg('fc-partdesign', {
        name: 'fc_partdesign',
        description: "【PartDesign】action: create_body|add_feature（pad/pocket/fillet/chamfer/pattern）|template（flange/bracket/plate/standoff）|status。pattern_kind=linear|polar（PolarPattern，总角 (0, 360]）；模板见 references/partdesign.md。valid/solids/volume 等。失败回滚；dry_run 预检。",
        parameters: {
            action: { type: 'string', description: 'create_body | add_feature | template | status（默认 status）' },
            template: { type: 'string', description: 'action=template：flange（法兰盘）| bracket（L 形支架）| plate（矩形安装板）| standoff（圆柱隔柱）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            body: { type: 'string', description: 'PartDesign::Body 名（create_body 时 = 新建名字，默认 Body；其余不给 = 文档里唯一的 Body）' },
            outer_dia: { type: 'number', description: 'flange：外径 mm（默认 80）；standoff：外径 mm（默认 10）' },
            inner_dia: { type: 'number', description: 'flange：中心内孔直径 mm（默认 0 = 实心；0 ≤ inner_dia < outer_dia）；standoff：内孔直径 mm（默认 4；0 = 实心）' },
            thickness: { type: 'number', description: 'flange：盘厚 mm（默认 10）；bracket / plate：厚度 mm（默认 6）' },
            bolt_count: { type: 'number', description: 'flange：螺栓孔数，沿分度圆均布（默认 0 = 无孔；1 = 单孔不阵列；上限 64）' },
            bolt_circle_dia: { type: 'number', description: 'flange：螺栓孔分度圆直径 mm（bolt_count>0 时必填）' },
            bolt_dia: { type: 'number', description: 'flange：螺栓孔直径 mm（bolt_count>0 时必填）' },
            width: { type: 'number', description: 'bracket：底板进深（Y）mm（默认 40）；plate：板宽 mm（默认 60）' },
            height: { type: 'number', description: 'bracket：总高（Z）mm（默认 40；须 > thickness）；standoff：柱高 mm（默认 12）' },
            hole_dia: { type: 'number', description: 'bracket：底板安装孔直径 mm（默认 6；hole_count>0 时须 < width − 2×thickness）；plate：四角安装孔直径 mm（默认 6）' },
            hole_count: { type: 'number', description: 'bracket：底板安装孔数，沿 X 均布（默认 2；0 = 无孔；上限 8）' },
            hole_inset: { type: 'number', description: 'plate：角孔孔心距板边 mm（默认 8；需 2×inset > hole_dia 且 length/width − 2×inset > hole_dia）' },
            center_bore_dia: { type: 'number', description: 'plate：中心孔直径 mm（默认 0 = 无；>0 时须 < min(length,width) 且不碰角孔）' },
            feature: { type: 'string', description: 'add_feature：pad | pocket | fillet | chamfer | pattern' },
            pattern_kind: { type: 'string', description: 'pattern：linear（默认，LinearPattern 线性阵列）| polar（PolarPattern 圆周阵列）' },
            feature_name: { type: 'string', description: '特征对象名（默认自动：Pad / Pocket / Fillet001 …）' },
            profile: { type: 'string', description: 'pad / pocket：草图对象名（必填）' },
            length: { type: 'number', description: 'pad / pocket：拉伸 / 切除深度 mm（pocket type=Length 时必填）；plate：板长 mm（默认 80）' },
            type: { type: 'string', description: 'pocket：Length（默认）| ThroughAll | UpToFace | UpToFirst' },
            reversed: { type: 'boolean', description: 'pad / pocket / pattern：方向反转' },
            midplane: { type: 'boolean', description: 'pad / pocket：中面' },
            base: { type: 'json', description: 'fillet / chamfer：[特征名, [边名…]]，如 ["Pocket",["Edge1","Edge3"]]；不给 = UseAllEdges' },
            radius: { type: 'number', description: 'fillet：半径 mm' },
            size: { type: 'number', description: 'chamfer：倒角尺寸 mm' },
            angle: { type: 'number', description: 'chamfer：角度（度，可选）；pattern_kind=polar：总角度（度，默认 360，范围 (0, 360]）' },
            originals: { type: 'json', description: 'pattern：要阵列的特征名数组，如 ["Pocket"]' },
            direction: { type: 'string', description: 'pattern：轴对象名（linear 默认 Body 的 X_Axis；polar 默认 Body 的 Z_Axis）' },
            spacing: { type: 'number', description: 'pattern（linear）：相邻副本间距 mm（polar 不需要）' },
            occurrences: { type: 'number', description: 'pattern：个数（默认 2）' },
            dry_run: { type: 'boolean', description: 'true = 预检：在事务里执行并立刻回滚（不写入文档）；用于先验证特征能否成功计算' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；重活调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.model,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create_body', 'add_feature', 'template', 'status'];
            if (!okActions.includes(action))
                return invalidArgs('不认识的 action: ' + action + '（create_body | add_feature | template | status）');
            // v2.12.0：模板参数在宿主侧先校验（非法 → INVALID_ARGS，不发起 RPC）；脚本里同样再校验一遍。
            // v3.0.1：校验逻辑抽到 lib/partdesign-args.js（对齐 cam-args / enclosure-args）；消息逐字不变。
            let templateParams = null;
            if (action === 'template') {
                const v = validateTemplateParams(args.template, args);
                if (v.error)
                    return invalidArgs(v.error);
                templateParams = v.params;
            }
            if (action === 'add_feature') {
                const feat = String(args.feature ?? '').toLowerCase();
                const okFeatures = ['pad', 'pocket', 'fillet', 'chamfer', 'pattern'];
                if (!okFeatures.includes(feat))
                    return invalidArgs('add_feature 需要 feature: pad | pocket | fillet | chamfer | pattern');
                if ((feat === 'pad' || feat === 'pocket') && !args.profile)
                    return invalidArgs(feat + ' 需要 profile（草图对象名）。');
                if (feat === 'pad' && (args.length === undefined || args.length === null))
                    return invalidArgs('pad 需要 length（拉伸深度 mm）。');
                if (feat === 'pocket' && String(args.type ?? 'Length') === 'Length' && (args.length === undefined || args.length === null))
                    return invalidArgs('pocket type=Length 需要 length（切除深度 mm）。');
                if (feat === 'fillet' && (args.radius === undefined || args.radius === null))
                    return invalidArgs('fillet 需要 radius（mm）。');
                if (feat === 'chamfer' && (args.size === undefined || args.size === null))
                    return invalidArgs('chamfer 需要 size（mm）。');
                if (feat === 'pattern') {
                    // originals 可能是数组或 JSON 字符串（宿主两种都传过）——统一折成数组再交给脚本校验。
                    let orig = args.originals;
                    if (typeof orig === 'string') {
                        try {
                            orig = JSON.parse(orig);
                        }
                        catch {
                            return invalidArgs('originals 不是合法 JSON 数组（如 ["Pocket"]）。');
                        }
                    }
                    if (!Array.isArray(orig) || orig.length === 0)
                        return invalidArgs('pattern 需要 originals（要阵列的特征名数组，如 ["Pocket"]）。');
                    const kind = String(args.pattern_kind ?? 'linear').toLowerCase();
                    if (!['linear', 'polar'].includes(kind))
                        return invalidArgs('pattern_kind 只支持 linear / polar（收到 ' + kind + '）。');
                    if (kind === 'linear' && (args.spacing === undefined || args.spacing === null))
                        return invalidArgs('linear pattern 需要 spacing（间距 mm）。');
                    if (kind === 'polar' && args.angle !== undefined && args.angle !== null) {
                        const ang = Number(args.angle);
                        if (!Number.isFinite(ang) || ang <= 0 || ang > 360)
                            return invalidArgs('polar pattern 的 angle 须在 (0, 360] 度（收到 ' + String(args.angle) + '）。');
                    }
                }
            }
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            // originals / base 可能是数组或 JSON 字符串（宿主两种都传过）——统一折成数组/对象再交给脚本。
            const normList = (v) => {
                if (v === undefined || v === null)
                    return null;
                if (typeof v === 'string') {
                    try {
                        const p = JSON.parse(v);
                        return Array.isArray(p) ? p : [p];
                    }
                    catch {
                        return [v];
                    }
                }
                return Array.isArray(v) ? v : [v];
            };
            const py = partDesignScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                bodyName: args.body ? String(args.body) : null,
                feature: args.feature ? String(args.feature) : null,
                featureName: args.feature_name ? String(args.feature_name) : null,
                profile: args.profile ? String(args.profile) : null,
                length: args.length ?? null,
                type: args.type ? String(args.type) : null,
                reversed: args.reversed === true,
                midplane: args.midplane === true,
                base: normList(args.base),
                radius: args.radius ?? null,
                size: args.size ?? null,
                angle: args.angle ?? null,
                originals: normList(args.originals),
                direction: args.direction ? String(args.direction) : null,
                spacing: args.spacing ?? null,
                occurrences: args.occurrences ?? null,
                patternKind: args.pattern_kind ? String(args.pattern_kind).toLowerCase() : 'linear',
                dryRun: args.dry_run === true,
                template: action === 'template' ? String(args.template).toLowerCase() : null,
                templateParams,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_partdesign 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_partdesign', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const mk = parseExecMarker(fullText, 'FC_PARTDESIGN_JSON', 'FC_PARTDESIGN_ERR');
            if (mk.state === 'json') {
                const info = asRecord(mk.value);
                const text = formatPartDesignStatus(info);
                if (info.empty === true || info.valid === true)
                    return ok('OK', text);
                return fail('SHAPE_INVALID', text, { details: { valid: false } });
            }
            if (mk.state === 'parse_failed')
                return fail('RECEIPT_PARSE_FAILED', '✗ fc_partdesign 回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
            if (mk.state === 'err')
                return fail('SHAPE_INVALID', '✗ ' + mk.message);
            return fail('NO_RECEIPT', '✗ fc_partdesign 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
