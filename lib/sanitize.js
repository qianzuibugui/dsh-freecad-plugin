/**
 * lossless-JSON 出口门（对齐 dsh-blender-plugin lib/contracts/lossless.js 的语义）。
 *
 * 宿主回执门会拒收 undefined / NaN / Infinity / -0（以及 function / symbol / bigint
 * 这类非 JSON 可序列化值）——一个字段写错，不该让整条工具回执通道变成不可用。
 * 本函数递归把这些值消毒成合法 JSON 等价物，并逐条记录 fix，供调用方附注 + warn。
 *
 * 良构值（string / boolean / 有限非 -0 的 number / null / 良构对象数组）原样透传
 * （对象/数组会重建引用，但内容不变）。循环引用置 null 防死循环（实践中回执不会成环）。
 */

import { applyEnvelope } from './envelope.js';

/**
 * @param {*} value 工具 execute 的原始返回体
 * @returns {{ value: *, fixes: string[] }} 消毒后的值 + fix 说明列表
 */
const NL = String.fromCharCode(10);
export const MAX_EXEC_TEXT = 16 * 1024;

/** 回执文本上限：脚本 print 洪水（几 MB 的列表 dump）不能直灌模型上下文。 */
export function capText(s) {
    if (s.length <= MAX_EXEC_TEXT)
        return s;
    if (s.includes('…[回执已截断：共 '))
        return s;
    return s.slice(0, MAX_EXEC_TEXT) +
        NL + '…[回执已截断：共 ' + String(s.length) + ' 字符，保留前 ' + String(MAX_EXEC_TEXT) +
        ']。脚本 print 过多时请把结果写文件、只 print 摘要。';
}

export function losslessSanitize(value) {
    const fixes = [];
    const seen = new WeakSet();
    const note = (p, what) => {
        fixes.push((p === '' ? '<root>' : p) + ': ' + what);
    };
    function walk(v, p) {
        if (v === undefined) {
            note(p, 'undefined→null');
            return null;
        }
        if (v === null)
            return null;
        const t = typeof v;
        if (t === 'number') {
            if (Number.isNaN(v)) {
                note(p, 'NaN→null');
                return null;
            }
            if (v === Infinity || v === -Infinity) {
                note(p, (v > 0 ? 'Infinity' : '-Infinity') + '→null');
                return null;
            }
            if (Object.is(v, -0)) {
                note(p, '-0→0');
                return 0;
            }
            return v;
        }
        if (t === 'string' || t === 'boolean')
            return v;
        if (t === 'function' || t === 'symbol') {
            note(p, t + '→null');
            return null;
        }
        if (t === 'bigint') {
            note(p, 'bigint→string');
            return v.toString();
        }
        // object / array
        if (seen.has(v)) {
            note(p, '循环引用→null');
            return null;
        }
        seen.add(v);
        try {
            if (Array.isArray(v)) {
                const out = new Array(v.length);
                for (let i = 0; i < v.length; i++)
                    out[i] = walk(v[i], p + '[' + i + ']');
                return out;
            }
            const out = {};
            for (const k of Object.keys(v))
                out[k] = walk(v[k], p === '' ? k : p + '.' + k);
            return out;
        }
        finally {
            // 只把「当前递归路径」当环检测：共享引用（DAG）不是循环，不能置 null。
            seen.delete(v);
        }
    }
    return { value: walk(value, ''), fixes };
}

/**
 * v0.10.0：工具 execute 守卫——reg() 用的统一出口包装（消毒门 + 异常兜底）。
 * v2.1.0：出口再套统一回执信封（lib/envelope.js）——每个回执都有 ok / code，
 * 失败时 error: { code, message, details? }；text 原样保留（向后兼容）。
 * 抽成纯函数以便单测直接验证（测试接缝，对齐 dsh-blender-plugin 的 __internals 语义）：
 *   ① 返回体过 losslessSanitize；消毒了就往 text 附注 + console.warn；
 *   ② execute 抛异常被接住、折成可读回执（指引先 fc_health），不上抛打断通道。
 * @param {string} key 工具 key（日志用）
 * @param {Function} execute 工具原 execute
 * @returns {Function} 包装后的 execute(args, exec)
 */
export function guardToolExecute(key, execute) {
    return async (args, exec) => {
        try {
            const raw = await execute(args, exec);
            const { value, fixes } = losslessSanitize(raw);
            // 统一出口截断：所有工具（包括 sketch / spreadsheet / partdesign 的格式化回执）都受上限保护。
            if (value !== null && typeof value === 'object' && typeof value.text === 'string')
                value.text = capText(value.text);
            if (fixes.length) {
                const note = '⚠️ 回执已消毒 ' + String(fixes.length) + ' 处非 lossless-JSON 值：' +
                    fixes.slice(0, 6).join(' · ') + (fixes.length > 6 ? ' …等' : '');
                if (value !== null && typeof value === 'object' && typeof value.text === 'string')
                    value.text += NL + note;
                console.warn('[dsh-freecad] ' + key + ': ' + note);
            }
            // v2.1.0：统一回执信封（ok / code / error）——不改 text。
            return applyEnvelope(key, value);
        }
        catch (e) {
            const m = e instanceof Error ? e.message : String(e);
            console.error('[dsh-freecad] tool ' + key + ' threw: ' + m);
            return applyEnvelope(key, {
                text: '✗ ' + key + ' 内部错误：' + m + NL + '请先跑 fc_health 看通道与 FreeCAD 状态。',
            }, { ok: false, code: 'TOOL_INTERNAL_ERROR' });
        }
    };
}
