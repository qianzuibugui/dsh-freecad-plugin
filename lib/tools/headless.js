/**
 * dsh-freecad-plugin —— 工具族：无头通道（headless）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { existsSync, readFileSync } from 'node:fs';
import { findFreeCADExe } from '../launch.js';
import { headlessFailCode } from '../headless.js';

export function registerHeadless(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 35) fc_headless ───────────────────────────
    // v2.9.0：与 GUI 通道平行的第二条传输——spawn freecadcmd 独立进程跑一次性脚本。
    // 协议 / 探针结论见 lib/headless.js 文件头（gbk stdout / exit code 不可信 / glb·截图 GUI-only）。
    reg('fc-headless', {
        name: 'fc_headless',
        description: "【FreeCAD 无头通道】spawn 独立 freecadcmd 进程跑脚本（无 GUI、不占 GUI 线程；批处理 / CI）。code 或 script 二选一；doc 可选 .FCStd 先打开。脚本调 fc_hl_emit 回结构化结果；失败折成 ok:false 带 traceback（exit code 仍是 0，只认 FC_HL_JSON）。不经 addon，不受 access_policy 限制。timeout 秒。",
        parameters: {
            code: { type: 'string', description: '内联执行的 Python 代码（与 script 二选一；print 输出随回执带回）' },
            script: { type: 'string', description: '要执行的 .py 文件绝对路径（与 code 二选一）' },
            doc: { type: 'string', description: '可选：先打开的 .FCStd 文档绝对路径（freecadcmd 文件参数，脚本里 App.getDocument 可用）' },
            timeout: { type: 'number', description: '无头进程超时（秒），默认 300，上限 1800' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.headless,
        async execute(args) {
            const code = typeof args.code === 'string' ? args.code : '';
            const scriptPath = typeof args.script === 'string' ? args.script.trim() : '';
            const docPath = typeof args.doc === 'string' ? args.doc.trim() : '';
            const hasCode = code.trim().length > 0;
            if (!hasCode && !scriptPath)
                return invalidArgs('code 与 script 至少给一个（code = 内联 Python，script = .py 文件路径）');
            if (hasCode && scriptPath)
                return invalidArgs('code 与 script 互斥，只给一个');
            let userSource = code;
            if (scriptPath) {
                if (!existsSync(scriptPath))
                    return invalidArgs('script 不存在: ' + scriptPath);
                try {
                    userSource = readFileSync(scriptPath, 'utf8');
                }
                catch (e) {
                    return invalidArgs('script 读取失败（' + scriptPath + '）: ' + (e instanceof Error ? e.message : String(e)));
                }
            }
            if (docPath) {
                if (!existsSync(docPath))
                    return invalidArgs('doc 不存在: ' + docPath);
                if (!/\.fcstd$/i.test(docPath))
                    return invalidArgs('doc 必须是 .FCStd 文件: ' + docPath);
            }
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const exeHit = findFreeCADExe(freecadExeCfg);
            const r = asRecord(await runHeadless({
                userSource,
                cfgCmd: freecadCmdCfg,
                freecadExeHit: exeHit,
                doc: docPath || null,
                timeoutMs: tm.seconds * 1000,
            }));
            const meta = asRecord(r.meta);
            const metaLine = '无头: ' + String(meta.ms ?? '?') + 'ms' +
                (meta.exitCode === undefined || meta.exitCode === null ? '' : ' · exit ' + String(meta.exitCode)) +
                (meta.exe ? ' · ' + String(meta.exe) : '') +
                (meta.warning ? ' · ⚠ ' + String(meta.warning) : '');
            if (r.ok !== true) {
                const kind = String(r.kind ?? 'internal');
                const lines = ['✗ fc_headless 失败（' + kind + '）: ' + String(r.error ?? '未知错误')];
                if (r.hint)
                    lines.push('修法: ' + String(r.hint));
                if (meta.stdoutTail)
                    lines.push('stdout 尾部: ' + String(meta.stdoutTail));
                if (meta.stderrTail)
                    lines.push('stderr 尾部: ' + String(meta.stderrTail));
                lines.push(metaLine);
                return fail(headlessFailCode(kind), capText(lines.join(NL)));
            }
            const res = asRecord(r.result);
            const scriptOk = res.ok !== false;
            const lines = [];
            lines.push((scriptOk ? '✓ ' : '✗ ') + 'fc_headless 完成 · ' + metaLine);
            lines.push(capText(JSON.stringify(res)));
            if (meta.stdoutTail)
                lines.push('stdout 尾部: ' + String(meta.stdoutTail));
            if (meta.stderrTail)
                lines.push('stderr 尾部: ' + String(meta.stderrTail));
            const text = capText(lines.join(NL));
            return scriptOk ? ok('OK', text, { result: res }) : fail('SCRIPT_FAILED', text, { result: res });
        },
    });
}
