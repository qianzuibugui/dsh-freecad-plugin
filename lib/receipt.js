/**
 * dsh-freecad-plugin —— 工具回执构造助手（v2.11.0 契约收敛）。
 *
 * 背景：v2.1.0 起所有工具回执都套统一信封 {ok, code, text, error?}，但 code 大多是
 * guardToolExecute 出口的 classifyReceipt() 用中文正则「猜」出来的——文本里碰巧出现
 * 「为空」「不一致」就会被误判成 INVALID_ARGS。v2.11.0 起每个工具的每条返回路径都
 * 显式声明 ok/code：成功用 ok(code, text, extra)，失败用 fail(code, text, extra)。
 * classifyReceipt 只保留为「旧工具 / 第三方扩展没声明 code」时的兜底。
 *
 * 用法：
 *   return ok('OK', '✓ 已删除 Box');
 *   return fail('INVALID_ARGS', '✗ doc_name 必填。');
 *   return ok('AUDIT_WARN', text);
 *   return fail('EXPORT_VERIFY_FAILED', text, { verify: info.verify, details: { task_id } });
 *
 * 约束：
 *   - code 必须在 CODES 里，且 CODES[code].ok 与调用的助手一致——写错码直接抛 TypeError
 *     （开发期错误；guardToolExecute 会兜成 TOOL_INTERNAL_ERROR 回执）。
 *   - text 是模型可见的中文渲染，原样透传；ok/code 只进信封，不改 text。
 *   - extra 里的字段（result / verify / task_id / image…）原样并入回执；其中 details 对象
 *     会被 applyEnvelope 合并进 error.details（显式上下文优先于文本正则抽取）。
 */
import { CODES } from './envelope.js';

function build(okFlag, code, text, extra) {
    const meta = CODES[code];
    if (!meta)
        throw new TypeError('未知结果码: ' + String(code));
    if (meta.ok !== okFlag)
        throw new TypeError('结果码 ' + code + ' 的 ok 语义是 ' + String(meta.ok) + '，不能用 ' + (okFlag ? 'ok()' : 'fail()'));
    const ex = extra !== null && typeof extra === 'object' && !Array.isArray(extra) ? extra : {};
    return { ...ex, text: String(text ?? ''), ok: okFlag, code };
}

/** 成功回执：ok=true + 码表里的成功 / 子状态码。 */
export function ok(code, text, extra) {
    return build(true, code, text, extra);
}

/** 失败回执：ok=false + 码表里的失败码。 */
export function fail(code, text, extra) {
    return build(false, code, text, extra);
}
