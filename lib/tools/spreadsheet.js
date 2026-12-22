/**
 * dsh-freecad-plugin —— 工具族：Spreadsheet 参数表（spreadsheet）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { spreadsheetScript } from '../scripts/spreadsheet.js';

export function registerSpreadsheet(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 29) fc_spreadsheet ───────────────────────────
    reg('fc-spreadsheet', {
        name: 'fc_spreadsheet',
        description: "【Spreadsheet 参数表】action: create | set（cells: {cell, value, alias?}，= 开头是公式）| status | bind（对象属性 ← expression 或 alias）| unbind。回执: contents / value / alias、used_range、state、errors、expressions。dry_run 预检回滚；timeout 秒；详见 references/spreadsheet.md。",
        parameters: {
            action: { type: 'string', description: 'create | set | status | bind | unbind（默认 status）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            sheet: { type: 'string', description: 'Spreadsheet::Sheet 名（create 时 = 新建名字，默认 Spreadsheet；其余不给 = 文档里唯一的表）' },
            cells: { type: 'json', description: 'set 用：数组 [{"cell":"A1","value":"20","alias":"width"},{"cell":"B1","value":"=width*depth"}]' },
            object: { type: 'string', description: 'bind / unbind：对象名（如 Box）' },
            property: { type: 'string', description: 'bind / unbind：属性名（如 Length）' },
            expression: { type: 'string', description: 'bind：FreeCAD 表达式（如 "Params.width" 或 "Params.width * 2"）' },
            alias: { type: 'string', description: 'bind：只给 alias → 自动 "<sheet>.<alias>"' },
            dry_run: { type: 'boolean', description: 'true = 预检：在事务里执行并立刻回滚（不写入文档）；用于先验证单元格 / 公式 / 绑定' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；重活调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.model,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create', 'set', 'status', 'bind', 'unbind'];
            if (!okActions.includes(action))
                return invalidArgs('不认识的 action: ' + action + '（create | set | status | bind | unbind）');
            const cells = parseJsonList(args.cells, 'cells');
            if (cells.err)
                return invalidArgs(cells.err);
            if (action === 'set') {
                if (cells.value.length === 0)
                    return invalidArgs('set 需要 cells（如 [{"cell":"A1","value":"20","alias":"width"}]）。');
                for (let i = 0; i < cells.value.length; i++) {
                    const c = cells.value[i];
                    if (c === null || typeof c !== 'object' || Array.isArray(c) || !c.cell)
                        return invalidArgs('cells[' + i + '] 需要对象且带 cell（如 A1）。');
                    if (c.value === undefined)
                        return invalidArgs('cells[' + i + '] (' + String(c.cell) + ') 缺 value。');
                }
            }
            if (action === 'bind' || action === 'unbind') {
                if (!args.object)
                    return invalidArgs(action + ' 需要 object（对象名）。');
                if (!args.property)
                    return invalidArgs(action + ' 需要 property（属性名，如 Length）。');
                if (action === 'bind' && !args.expression && !args.alias)
                    return invalidArgs('bind 需要 expression（如 "Params.width"）或 alias（如 "width"）。');
            }
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = spreadsheetScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                sheetName: args.sheet ? String(args.sheet) : null,
                cells: cells.value,
                object: args.object ? String(args.object) : null,
                property: args.property ? String(args.property) : null,
                expression: args.expression ?? null,
                alias: args.alias ? String(args.alias) : null,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_spreadsheet 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_spreadsheet', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_SPREADSHEET_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_SPREADSHEET_JSON'.length).split(NL)[0]));
                }
                catch {
                    return fail('RECEIPT_PARSE_FAILED', '✗ fc_spreadsheet 回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
                }
                if (action === 'bind' || action === 'unbind')
                    return ok('OK', formatSpreadsheetBind(info));
                const text = formatSpreadsheetStatus(info);
                const errs = Array.isArray(info.errors) ? info.errors : [];
                if (errs.length)
                    return fail('SPREADSHEET_FAILED', text, { details: { errors: errs } });
                return ok('OK', text);
            }
            const eIdx = fullText.indexOf('FC_SPREADSHEET_ERR');
            if (eIdx >= 0)
                return fail('SPREADSHEET_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_SPREADSHEET_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ fc_spreadsheet 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
