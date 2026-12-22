/**
 * dsh-freecad-plugin —— 工具族：FEM 求解（fem_run）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';

export function registerFem(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 17) fc_fem_run ───────────────────────────
    reg('fc-fem-run', {
        name: 'fc_fem_run',
        description: "【FreeCAD FEM 求解】对已有 FEM 分析容器（Fem::AnalysisPython + 材料 + 网格 + 约束）跑 CalculiX，返回 vonMises 应力 / 位移 / 节点数 / 结果对象名。ConstraintForce 需 Force + References + Direction；求解占 GUI 线程，可传 timeout（秒）。失败回执带 working_dir。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            analysis_name: { type: 'string', description: 'FEM 分析容器对象名（Fem::AnalysisPython）' },
            timeout: { type: 'number', description: '求解器超时（秒，整数；不传用 addon 默认 600）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.fem,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const analysisName = String(args.analysis_name ?? '');
            if (!docName || !analysisName)
                return invalidArgs('doc_name / analysis_name 必填。');
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Math.round(Number(args.timeout));
            const validTimeout = timeoutArg !== null && Number.isFinite(timeoutArg) && timeoutArg >= 1;
            // addon 校验 timeout 必须是整数——不传时省略参数走默认 600，别传 null。
            const femArgs = validTimeout ? [docName, analysisName, timeoutArg] : [docName, analysisName];
            const rpcTimeoutMs = validTimeout
                ? Math.min(HOST_MAX, Math.max(30000, (timeoutArg + 15) * 1000))
                : FEM_RPC_TIMEOUT;
            const r = await rpc('run_fem_analysis', femArgs, rpcTimeoutMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ run_fem_analysis 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true) {
                const fmt = (x) => {
                    const n = Number(x);
                    return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '-';
                };
                const loads = Array.isArray(res.applied_loads)
                    ? res.applied_loads.map((l0) => {
                        const l = asRecord(l0);
                        return String(l.kind ?? '?') + '→' + (Array.isArray(l.references) ? l.references.join(',') : '?');
                    }).join('  ')
                    : '?';
                return ok('OK',
                    '✓ 求解完成 · 结果对象: ' + String(res.result_object ?? '?') + NL +
                    '节点数: ' + String(res.node_count ?? '?') + NL +
                    'vonMises(MPa): max ' + fmt(res.max_von_mises_MPa) + ' · min ' + fmt(res.min_von_mises_MPa) + NL +
                    '位移(mm): max ' + fmt(res.max_displacement_mm) + ' · min ' + fmt(res.min_displacement_mm) + NL +
                    '载荷: ' + loads);
            }
            const parts = ['✗ 求解失败: ' + String(res.error ?? '?')];
            if (res.working_dir)
                parts.push('working_dir: ' + String(res.working_dir) + '（含 .inp/.dat/.frd，排查失败看这里）');
            return fail('FEM_FAILED', capText(parts.join(NL)),
                res.working_dir ? { details: { working_dir: String(res.working_dir) } } : undefined);
        },
    });
}
