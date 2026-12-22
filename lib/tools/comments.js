/**
 * dsh-freecad-plugin —— 工具族：空间注释（comment_create / list / update / delete / confirm）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, commentFailCode, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';

export function registerComments(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 21) fc_comment_create ───────────────────────────
    reg('fc-comment-create', {
        name: 'fc_comment_create',
        description: "【FreeCAD 空间注释】在 3D 模型里留注释（视口编号标记 + sidecar 持久化）。anchor 四种：不传=GUI 当前选择；{\"object_name\":\"Box\"} 对象级；再加 \"subelement\":\"Face1\" 子元素级；{\"type\":\"point\",\"position\":{\"x\":0,\"y\":0,\"z\":0}} 自由点。新注释从 open 开始；kind=edit_request（默认）| approval。写操作。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            text: { type: 'string', description: '注释正文（必填，非空）' },
            anchor: { type: 'json', description: '锚点 JSON（可选；不传 = 用 GUI 当前选择）。见 description 的四种给法' },
            kind: { type: 'string', description: 'edit_request（默认）| approval' },
            author: { type: 'string', description: '作者（默认 "user"）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const text = String(args.text ?? '');
            if (!docName)
                return invalidArgs('doc_name 必填。');
            if (!text.trim())
                return invalidArgs('text 必填且非空（注释正文）。');
            const anchor = parseProps(args.anchor);
            if (anchor.err)
                return invalidArgs(anchor.err);
            const commentData = { text };
            if (args.kind)
                commentData.kind = String(args.kind);
            if (args.author)
                commentData.author = String(args.author);
            // anchor 没传或为空对象 → 不带 anchor 键，让 addon 回退到 GUI 当前选择
            if (args.anchor !== undefined && args.anchor !== null && Object.keys(anchor.value).length > 0)
                commentData.anchor = anchor.value;
            const r = await rpc('create_spatial_comment', [docName, commentData], T.comment);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ create_spatial_comment 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true) {
                const c = asRecord(res.comment);
                const a = asRecord(c.anchor);
                return ok('OK',
                    '✓ 已创建空间注释 · id: ' + String(c.id ?? '?') + NL +
                    'status: open · kind: ' + String(c.kind ?? 'edit_request') + NL +
                    '正文: ' + capText(String(c.text ?? text)) + NL +
                    'anchor: ' + String(a.type ?? '?') +
                    (a.object_name ? ' · object=' + String(a.object_name) : '') +
                    (a.subelement ? ' · sub=' + String(a.subelement) : '') + NL +
                    '视口会渲染成编号标记；sidecar: ' + String(res.sidecar_path ?? '?'));
            }
            return fail(commentFailCode(r, res), commentErrorText(r, res));
        },
    });

    // ─────────────────────────── 22) fc_comment_list ───────────────────────────
    reg('fc-comment-list', {
        name: 'fc_comment_list',
        description: "【FreeCAD 空间注释·列表】列出文档里的空间注释（默认不含已解决；include_resolved=true 可含）。可按 status / object_name / thread_id 过滤。回执含 sidecar 路径。只读。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            status: { type: 'string', description: '按状态精确过滤：open | resolution_proposed | resolved' },
            include_resolved: { type: 'boolean', description: 'true = 连已解决的一起列（默认不含）' },
            object_name: { type: 'string', description: '只看锚在某个对象上的注释' },
            thread_id: { type: 'string', description: '只看某个讨论串' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            if (!docName)
                return invalidArgs('doc_name 必填。');
            const filters = {};
            if (args.status)
                filters.status = String(args.status);
            if (args.include_resolved === true)
                filters.include_resolved = true;
            if (args.object_name)
                filters.object_name = String(args.object_name);
            if (args.thread_id)
                filters.thread_id = String(args.thread_id);
            const r = await rpc('list_spatial_comments', [docName, filters], T.comment);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ list_spatial_comments 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success !== true)
                return fail(commentFailCode(r, res), commentErrorText(r, res));
            const comments = Array.isArray(res.comments) ? res.comments : [];
            if (comments.length === 0)
                return ok('OK',
                    '文档 ' + docName + ' 没有符合条件的空间注释' +
                    (filters.status ? '（status=' + filters.status + '）' : '（默认不含已解决；include_resolved=true 可含）') + '。');
            const lines = ['空间注释 ' + String(comments.length) + ' 条 · sidecar: ' + String(res.sidecar_path ?? '?') + ':'];
            for (const c of comments.slice(0, 50))
                lines.push('· ' + formatComment(c));
            if (comments.length > 50)
                lines.push('…还有 ' + String(comments.length - 50) + ' 条');
            return ok('OK', lines.join(NL));
        },
    });

    // ─────────────────────────── 23) fc_comment_update ───────────────────────────
    reg('fc-comment-update', {
        name: 'fc_comment_update',
        description: "【FreeCAD 空间注释·更新】改一条注释的正文 / 类别 / 状态 / 解决备注。status 只能设 open 或 resolution_proposed（提出解决方案）——不能直接设 resolved，最终解决要走 fc_comment_confirm（且需先 propose）。已 resolved 的注释不可再改。写操作。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            comment_id: { type: 'string', description: '注释 id（fc_comment_create / fc_comment_list 返回）' },
            text: { type: 'string', description: '新正文（可选）' },
            kind: { type: 'string', description: 'edit_request | approval（可选）' },
            status: { type: 'string', description: 'open | resolution_proposed（可选；resolved 请用 fc_comment_confirm）' },
            resolution_note: { type: 'string', description: '解决备注（可选；propose 方案时写在这里）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const commentId = String(args.comment_id ?? '');
            if (!docName || !commentId)
                return invalidArgs('doc_name / comment_id 必填。');
            const patch = {};
            if (args.text !== undefined && args.text !== null)
                patch.text = String(args.text);
            if (args.kind)
                patch.kind = String(args.kind);
            if (args.status) {
                const st = String(args.status);
                if (st === 'resolved')
                    return invalidArgs('status 不能直接设 resolved——最终解决要用 fc_comment_confirm，' +
                        '且需先用本工具 status=resolution_proposed 提出方案。');
                patch.status = st;
            }
            if (args.resolution_note !== undefined && args.resolution_note !== null)
                patch.resolution_note = String(args.resolution_note);
            if (Object.keys(patch).length === 0)
                return invalidArgs('至少给一个要改的字段（text / kind / status / resolution_note）。');
            const r = await rpc('update_spatial_comment', [docName, commentId, patch], T.comment);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ update_spatial_comment 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', '✓ 已更新注释 · ' + formatComment(res.comment));
            return fail(commentFailCode(r, res), commentErrorText(r, res));
        },
    });

    // ─────────────────────────── 24) fc_comment_delete ───────────────────────────
    reg('fc-comment-delete', {
        name: 'fc_comment_delete',
        description: "【FreeCAD 空间注释·删除】删掉一条注释（视口标记与 sidecar 记录一并移除）。删除无法经插件撤销，risky 操作前先 fc_rt_see 截图存证。写操作。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            comment_id: { type: 'string', description: '注释 id' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const commentId = String(args.comment_id ?? '');
            if (!docName || !commentId)
                return invalidArgs('doc_name / comment_id 必填。');
            const r = await rpc('delete_spatial_comment', [docName, commentId], T.comment);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ delete_spatial_comment 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', '✓ 已删除注释 ' + commentId);
            return fail(commentFailCode(r, res), commentErrorText(r, res));
        },
    });

    // ─────────────────────────── 25) fc_comment_confirm ───────────────────────────
    reg('fc-comment-confirm', {
        name: 'fc_comment_confirm',
        description: "【FreeCAD 空间注释·确认解决】把已是 resolution_proposed 的注释标为 resolved（可附 resolution_note）；先用 fc_comment_update 提方案。addon 本意是用户在 UI 里确认——AI 通常只应 propose，别擅自确认。写操作。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            comment_id: { type: 'string', description: '注释 id（须已是 resolution_proposed）' },
            resolution_note: { type: 'string', description: '解决备注（可选）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const commentId = String(args.comment_id ?? '');
            if (!docName || !commentId)
                return invalidArgs('doc_name / comment_id 必填。');
            const note = args.resolution_note !== undefined && args.resolution_note !== null
                ? String(args.resolution_note) : null;
            const confirmArgs = note !== null ? [docName, commentId, note] : [docName, commentId];
            const r = await rpc('confirm_spatial_comment_resolution', confirmArgs, T.comment);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ confirm_spatial_comment_resolution 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', '✓ 注释已标记为 resolved · ' + formatComment(res.comment));
            return fail(commentFailCode(r, res), commentErrorText(r, res));
        },
    });
}
