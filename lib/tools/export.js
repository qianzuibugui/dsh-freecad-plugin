/**
 * dsh-freecad-plugin —— 工具族：导出 / TechDraw 工程图（export · techdraw_export · techdraw_dimension）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { exportScript, techDrawScript, techDrawDimensionScript } from '../scripts/export.js';

export function registerExport(reg, env) {
    const { ctx, cfg, rpc, runHeadless, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 6) fc_export ───────────────────────────
    reg('fc-export', {
        name: 'fc_export',
        description: "【导出交付】把文档或指定对象导出为 glb / step / stl / 3mf / iges / brep，回执含 path + bytes + md5；默认重开文件回读校验（valid / solids / volume / bbox 与源比对，失败 EXPORT_VERIFY_FAILED）。verify=false 跳过；timeout 秒；导出前先 fc_audit。",
        parameters: {
            format: { type: 'string', description: 'glb | step | stl | 3mf | iges | brep（默认 glb）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            path: { type: 'string', description: '输出文件绝对路径（默认自动命名）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），大装配建议 120–300' },
            linear_deflection: { type: 'number', description: 'STL 网格线性偏差（mm），越小越细，默认 0.1；仅影响 stl' },
            angular_deflection: { type: 'number', description: 'STL 网格角度偏差（弧度），越小越细，默认 0.5；仅影响 stl' },
            verify: { type: 'boolean', description: 'true（默认）= 导出后重开文件回读校验；false = 跳过（只报 bytes/md5，不推荐交付）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.export,
        async execute(args) {
            const fmtRaw = String(args.format ?? 'glb').toLowerCase();
            if (!['glb', 'step', 'stl', '3mf', 'iges', 'brep'].includes(fmtRaw))
                return invalidArgs('format 只支持 glb / step / stl / 3mf / iges / brep（收到 ' + fmtRaw + '）');
            // path 后缀一致性：format=step 却给 .glb 会把 STEP 内容写进 .glb 且不报错——提前拦下。
            const wantExts = fmtRaw === 'step' ? ['.step', '.stp']
                : fmtRaw === 'iges' ? ['.iges', '.igs']
                : ['.' + fmtRaw];
            if (args.path) {
                const low = String(args.path).toLowerCase();
                if (!wantExts.some((e) => low.endsWith(e)))
                    return invalidArgs('path 后缀与 format=' + fmtRaw + ' 不一致: ' + String(args.path) + NL +
                        '应使用 ' + wantExts.join(' 或 ') + ' 后缀（或不传 path，让它自动命名）。');
            }
            const docName = args.doc_name ? String(args.doc_name) : null;
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const outPath = args.path ? String(args.path) : null;
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
            ? Math.min(HOST_MAX, Math.max(20000, (timeoutArg + 15) * 1000))
            : EXPORT_RPC_TIMEOUT;
            const py = exportScript({
                fmt: fmtRaw,
                docName,
                objNames,
                outPath,
                baseDir: env.exportsDirCfg || '',
                linearDeflection: args.linear_deflection,
                angularDeflection: args.angular_deflection,
                verify: args.verify !== false,
            });
            const r = await rpc('execute_code', [py, timeoutArg, false], rpcTimeoutMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ export 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_EXPORT_JSON');
            const eIdx = fullText.indexOf('FC_EXPORT_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_EXPORT_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ export 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                const text = formatExportResult(info);
                if (info.verify && info.verify.ok === false)
                    return fail('EXPORT_VERIFY_FAILED', text, { verify: info.verify, result: info });
                return ok('OK', text, { verify: info.verify, result: info });
            }
            if (eIdx >= 0)
                return fail('EXPORT_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_EXPORT_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ export 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });

    // ─────────────────────────── 36) fc_techdraw_export ───────────────────────────
    // v2.10.0：恢复 v0.9.0 / v0.11.0 的 TechDraw 工程图能力（v2.0.0 曾随 DXF 一起移除）。
    // 只恢复 PDF/SVG 页面导出 + 尺寸标注，不恢复 DXF。
    reg('fc-techdraw-export', {
        name: 'fc_techdraw_export',
        description: "【TechDraw 工程图导出】建页（默认 ISO A4 横版模板 + 标题栏）+ 投影视图 → PDF/SVG。views: front/back/top/bottom/left/right/iso（按象限铺开）；自动回填标题栏；page 给定时复导出已有页面；format 只支持 pdf/svg；会在文档新增 Page/Template/View。GUI-only；导出前先 fc_audit。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            views: { type: 'string', description: '逗号分隔的视图方向：front/back/top/bottom/left/right/iso（默认 front）' },
            scale: { type: 'number', description: '视图比例（不给 = 自动）' },
            title: { type: 'string', description: '标题栏图名（不给 = 第一个对象名 / 文档名）；自动回填 FC-Title / FC-Date / FC-SC' },
            template: { type: 'string', description: 'TechDraw 模板（相对 Templates 目录或绝对路径；默认 ISO/A4_Landscape_TD.svg）' },
            format: { type: 'string', description: 'pdf | svg（默认 pdf）' },
            path: { type: 'string', description: '输出文件绝对路径（默认自动命名到导出目录）' },
            page: { type: 'string', description: '已有页面对象名：给定时导出该页面（不再新建 page/view，忽略 objects/views/scale/title/template）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；复杂零件调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.techdraw,
        async execute(args) {
            const fmtRaw = String(args.format ?? 'pdf').toLowerCase();
            if (!['pdf', 'svg'].includes(fmtRaw))
                return invalidArgs('format 只支持 pdf / svg（收到 ' + fmtRaw + '）');
            // path 后缀一致性：format=pdf 却给 .svg 会把 PDF 写进 .svg——提前拦下。
            if (args.path) {
                const low = String(args.path).toLowerCase();
                const wantExt = '.' + fmtRaw;
                if (!low.endsWith(wantExt))
                    return invalidArgs('path 后缀与 format=' + fmtRaw + ' 不一致: ' + String(args.path) + NL +
                        '应使用 ' + wantExt + ' 后缀（或不传 path，让它自动命名）。');
            }
            const docName = args.doc_name ? String(args.doc_name) : null;
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const views = args.views
                ? String(args.views).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
                : [];
            const rawScale = args.scale === undefined || args.scale === null ? null : Number(args.scale);
            const scale = rawScale !== null && Number.isFinite(rawScale) && rawScale > 0 ? rawScale : null;
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = techDrawScript({
                docName,
                objNames,
                views,
                scale,
                fmt: fmtRaw,
                outPath: args.path ? String(args.path) : null,
                baseDir: env.exportsDirCfg || '',
                templateName: args.template ? String(args.template) : null,
                title: args.title ? String(args.title) : null,
                pageName: args.page ? String(args.page) : null,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ techdraw 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_techdraw_export', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_TECHDRAW_JSON');
            const eIdx = fullText.indexOf('FC_TECHDRAW_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_TECHDRAW_JSON'.length).split(NL)[0]));
                }
                catch {
                    return fail('RECEIPT_PARSE_FAILED', '✗ techdraw 回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
                }
                // v2.14.0：成功回执附结构化 result（供 fc_deliver 直接读取，不再解析文本）；文本格式不变。
                return ok('OK',
                    '✓ 工程图导出完成 [' + String(info.format) + ']' + NL +
                    'path: ' + String(info.path) + NL +
                    'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) + NL +
                    'doc: ' + String(info.doc) + ' · page: ' + String(info.page) + NL +
                    'views: ' + JSON.stringify(info.views ?? []) + ' · objects: ' + JSON.stringify(info.objects ?? []),
                    { result: info });
            }
            if (eIdx >= 0)
                return fail('EXPORT_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_TECHDRAW_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ techdraw 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });

    // ─────────────────────────── 37) fc_techdraw_dimension ───────────────────────────
    reg('fc-techdraw-dimension', {
        name: 'fc_techdraw_dimension',
        description: "【TechDraw 尺寸标注】给已有页面投影视图加 DrawViewDimension。type: Distance|DistanceX|DistanceY|Radius|Diameter|Angle|Angle3Pt；refs 逗号分隔 0 基（如 Edge0 / Vertex0,Vertex2）；page/view 缺省自动；x/y 文字位置；format/measure_type/label。加完用 fc_techdraw_export(page=…) 复导出。写操作。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            page: { type: 'string', description: '页面对象名（默认：文档里最后一个 TechDraw::DrawPage）' },
            view: { type: 'string', description: '投影视图对象名（默认：页面上唯一的 DrawViewPart）' },
            type: { type: 'string', description: 'Distance | DistanceX | DistanceY | Radius | Diameter | Angle | Angle3Pt（默认 Distance）' },
            refs: { type: 'string', description: '子元素名，逗号分隔（0 基）："Edge0" / "Vertex0,Vertex2" / "Edge0,Edge1"' },
            x: { type: 'number', description: '文字 X（页面 mm；不给 = 自动）' },
            y: { type: 'number', description: '文字 Y（页面 mm；不给 = 自动）' },
            format: { type: 'string', description: 'FormatSpec（默认 %.2w）' },
            measure_type: { type: 'string', description: 'Projected（默认）| True' },
            label: { type: 'string', description: '新对象名（可选）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；复杂零件调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.techdraw,
        async execute(args) {
            const type = String(args.type ?? 'Distance');
            const allowed = ['Distance', 'DistanceX', 'DistanceY', 'Radius', 'Diameter', 'Angle', 'Angle3Pt'];
            if (!allowed.includes(type))
                return invalidArgs('type 不支持: ' + type + NL + '可用: ' + allowed.join(' / '));
            const refs = args.refs ? String(args.refs).split(',').map((s) => s.trim()).filter(Boolean) : [];
            if (refs.length === 0)
                return invalidArgs('refs 必填：子元素名，逗号分隔（0 基）：如 "Edge0" 或 "Vertex0,Vertex2"。');
            const xN = args.x === undefined || args.x === null ? null : Number(args.x);
            const yN = args.y === undefined || args.y === null ? null : Number(args.y);
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = techDrawDimensionScript({
                docName: args.doc_name ? String(args.doc_name) : null,
                pageName: args.page ? String(args.page) : null,
                viewName: args.view ? String(args.view) : null,
                type,
                refs,
                x: xN !== null && Number.isFinite(xN) ? xN : null,
                y: yN !== null && Number.isFinite(yN) ? yN : null,
                fmt: args.format ? String(args.format) : null,
                measureType: args.measure_type ? String(args.measure_type) : null,
                label: args.label ? String(args.label) : null,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ 尺寸标注调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_techdraw_dimension', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_DIM_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_DIM_JSON'.length).split(NL)[0]));
                }
                catch {
                    return fail('RECEIPT_PARSE_FAILED', '✗ 尺寸标注回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
                }
                return ok('OK',
                    '✓ 尺寸标注已添加 [' + String(info.type) + '] ' + String(info.name) + NL +
                    'value: ' + String(info.value) + ' mm · text: ' + String(info.text) + NL +
                    'page: ' + String(info.page) + ' · view: ' + String(info.view) + NL +
                    'x: ' + String(info.x) + ' · y: ' + String(info.y) + NL +
                    '导出：fc_techdraw_export(page="' + String(info.page) + '")。');
            }
            const eIdx = fullText.indexOf('FC_DIM_ERR');
            if (eIdx >= 0)
                return fail('EXEC_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_DIM_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ 尺寸标注没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
