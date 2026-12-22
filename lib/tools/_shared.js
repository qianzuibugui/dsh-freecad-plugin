/**
 * dsh-freecad-plugin —— 工具层共享助手（v2.11.0 拆单体时抽出）。
 * 回执格式化在 _format.js；这里放参数解析 / 超时预算 / 错误回执 / 板型预设 / enclosure 判据。
 */
import { NL, HOST_MAX, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
export { capText, MAX_EXEC_TEXT } from '../sanitize.js';
export { rpcFailCode } from '../envelope.js';

// —— 图像附件（对齐 dsh-blender-plugin lib/utils/image.js：失败不静默，返回 why 由调用方写进文本）——
export async function toAttachment(ctx, data, filename) {
    try {
        const attachments = ctx.get('attachments');
        if (!attachments)
            return { why: '宿主没有 attachments 服务（ctx.get("attachments") 为空）' };
        const mediaTypes = attachments.imageLimits?.mediaTypes ?? [];
        if (!mediaTypes.includes('image/png'))
            return { why: '宿主 imageLimits.mediaTypes 不含 image/png（' + JSON.stringify(mediaTypes) + '）' };
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: filename });
        return {
            ref: {
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType,
                bytes: ref.bytes,
                width: ref.width,
                height: ref.height,
                ...(ref.name === undefined ? {} : { name: ref.name }),
            },
        };
    }
    catch (e) {
        return { why: 'saveImage 失败：' + (e instanceof Error ? e.message : String(e)) };
    }
}


export function asRecord(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x) ? x : {};
}


/** v2.7.0：host 层参数错误统一回执——显式 ok:false / code:INVALID_ARGS（不依赖文本分类）。 */
export function invalidArgs(text) {
    const t = String(text ?? '');
    return { text: t.startsWith('✗') ? t : '✗ ' + t, ok: false, code: 'INVALID_ARGS' };
}


/**
 * v2.7.0：execute_code 的 still_running 回执——任务没失败，只是调用方等超时了。
 * 必须保留 task_id（交给 fc_task_status 取最终结果），别落到「没有产出回执」。
 */
export function stillRunningResult(toolName, res) {
    const r = asRecord(res);
    if (r.mutation_outcome !== 'still_running')
        return null;
    const taskId = r.task_id;
    const lines = ['✗ ' + toolName + ' 调用方超时，但任务仍在 GUI 线程运行（并未失败）'];
    if (taskId !== undefined && taskId !== null)
        lines.push('task_id: ' + String(taskId));
    lines.push('mutation: still_running');
    if (r.error)
        lines.push(String(r.error));
    lines.push('⚠ 不要直接重发同样的调用（会堆积任务）。先用 fc_task_status 带 task_id 取最终结果；' +
        '或 fc_health 确认 quiescent=true 后再决定。');
    const out = { text: lines.join(NL), ok: false, code: 'TIMEOUT_STILL_RUNNING' };
    if (taskId !== undefined && taskId !== null)
        out.task_id = taskId;
    return out;
}


// defineTool 契约：output { schema, render } 必填；render 把 {text, image} 回执映射成 ContentBlock[]
// （形态对齐 dsh-blender-plugin lib/ui/cards.js 的 renderOne）。
export const ANY_SCHEMA = { type: 'json' };
export function renderOne(_args, value) {
    const v = asRecord(value);
    let text = String(v.text ?? '');
    // v2.1.0：把统一回执信封暴露给模型——一行机器可读的 ok / code。
    // value 的结构化字段本身不进模型上下文；模型看到的是 render 返回的 blocks。
    if (typeof v.ok === 'boolean' && typeof v.code === 'string')
        text += NL + 'envelope: ok=' + String(v.ok) + ' · code=' + String(v.code);
    const blocks = [{ type: 'text', text }];
    if (v.image)
        blocks.push({ type: 'image', attachment: v.image });
    return blocks;
}


export function pick(obj, ...keys) {
    for (const k of keys) {
        if (obj && obj[k] !== undefined && obj[k] !== null)
            return obj[k];
    }
    return undefined;
}


// properties 参数：宿主一般直接传对象；模型偶尔会传 JSON 字符串——两种都接，解析失败给友好错误。
export function parseProps(raw) {
    if (raw === undefined || raw === null)
        return { value: {} };
    let v = raw;
    if (typeof v === 'string') {
        try {
            v = JSON.parse(v);
        }
        catch (e) {
            return { err: '✗ properties 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)) };
        }
    }
    if (typeof v !== 'object' || Array.isArray(v))
        return { err: '✗ properties 必须是 JSON 对象（属性名 → 值）。' };
    return { value: v };
}

/**
 * v3.0.1：execute_code 标记回执统一提取（替代散在 16 处的 indexOf→split(NL)[0]→JSON.parse 复制块）。
 * fullText 由调用方拼 message+output+error；jsonMarker / errMarker 可只给 json。
 * 返回判别式结果——失败码与文案由各工具自己定（码表词汇是工具级决策）：
 *   { state: 'json', value }           json 标记命中且解析成功（value 为原始解析结果，asRecord 由调用方决定）
 *   { state: 'parse_failed', message } json 标记命中但解析失败（message = 异常文本）
 *   { state: 'err', message }          err 标记命中（json 未命中时）；errJson=true 时改为
 *                                     { state: 'err', value, message? }——载荷按 JSON 解析，
 *                                     解析失败 value=null 且 message 给原始文本（fc_cam 专用）
 *   { state: 'none' }                  两个标记都没有（exec 可能报错，调用方折 NO_RECEIPT）
 */
export function parseExecMarker(fullText, jsonMarker, errMarker, errJson = false) {
    const text = String(fullText ?? '');
    const j = jsonMarker ? text.indexOf(jsonMarker) : -1;
    if (j >= 0) {
        try {
            return { state: 'json', value: JSON.parse(text.slice(j + jsonMarker.length).split(NL)[0]) };
        }
        catch (e) {
            return { state: 'parse_failed', message: e instanceof Error ? e.message : String(e) };
        }
    }
    const em = errMarker ? text.indexOf(errMarker) : -1;
    if (em >= 0) {
        const raw = text.slice(em + errMarker.length).split(NL)[0];
        if (!errJson)
        {
            // v3.0.1：ERR 载荷正迁移到单行 JSON {"message"[, "stage"]}（fcPrelude._fc_err_out）——
            // 解析成功取 message（带 stage 前缀）；失败保留原文（向后兼容旧文本载荷，cam 走 errJson 分支）。
            try {
                const obj = JSON.parse(raw);
                if (obj !== null && typeof obj === 'object' && typeof obj.message === 'string')
                    return { state: 'err', message: (typeof obj.stage === 'string' && obj.stage ? '（' + obj.stage + '）' : '') + obj.message };
            }
            catch { /* 旧文本载荷 */ }
            return { state: 'err', message: raw };
        }
        try {
            return { state: 'err', value: JSON.parse(raw) };
        }
        catch {
            return { state: 'err', value: null, message: raw };
        }
    }
    return { state: 'none' };
}


// ── v0.14.0：fc_sketch 回执折算 ─────────────────────────────────────────────
// 约束规格数组：宿主传数组，模型偶尔传 JSON 字符串——两种都接。
export function parseJsonList(raw, label) {
    if (raw === undefined || raw === null)
        return { value: [] };
    let v = raw;
    if (typeof v === 'string') {
        try {
            v = JSON.parse(v);
        }
        catch (e) {
            return { err: '✗ ' + label + ' 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)) };
        }
    }
    if (!Array.isArray(v))
        return { err: '✗ ' + label + ' 必须是 JSON 数组。' };
    return { value: v };
}

// v2.7.0：通用 GUI 线程超时解析（fc_measure / fc_assembly / fc_enclosure / fc_sketch /
// fc_spreadsheet / fc_partdesign 共用）：默认 300s；显式 timeout 按秒钳到 (0, 1800]；
// RPC 预算 = addon 超时 + 15s 余量，宿主 timeoutMs（T.measure / T.assembly / T.model / T.do）= HOST_MAX
// 覆盖内部最坏值。
export function resolveExecTimeout(raw, defaultSeconds = MEASURE_DEFAULT_TIMEOUT_S) {
    if (raw === undefined || raw === null)
        return { seconds: defaultSeconds, rpcMs: (defaultSeconds + 15) * 1000 };
    if (typeof raw === 'boolean')
        return { error: '✗ timeout 必须是正数（秒），如 600' };
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0)
        return { error: '✗ timeout 必须是正数（秒），如 600' };
    const seconds = Math.min(1800, n);
    return { seconds, rpcMs: Math.min(HOST_MAX, Math.max(10000, (seconds + 15) * 1000)) };
}
export function resolveMeasureTimeout(raw) {
    return resolveExecTimeout(raw, MEASURE_DEFAULT_TIMEOUT_S);
}


// v2.3.0：板子预设——fc_enclosure 把预设名展开成尺寸 / 孔距 / 接口（显式参数优先）。
// 接口位置 = 板局部坐标（原点 = 孔基准角，与 mount_inset 同约定）。
// v2.4.0：数值按官方机械图重校（Pi 4 DXF + Pi 5 STEP 实测）：
//   · 坐标轴约定：front = y=0 长边（USB-C / micro HDMI 边），x 从 0→85，y 从 0→56；
//     Pi 4 的 USB/网口在 right 边（x=85），不是 left——旧版左右镜像了。
//   · cav_z 由预设给默认值（27.0）：容得下叠层 USB-A（最高 ~16.5mm）+ 卡扣窗口带。
export const BOARD_PRESETS = {
    rpi4b: {
        board_w: 85, board_h: 56, board_t: 1.5,
        mount_pitch_x: 58, mount_pitch_y: 49, mount_inset: 3.5, mount_dia: 2.7,
        ports: {
            front: [["usbc", 11.2], ["hdmi", 26.0], ["hdmi", 39.5], ["audio", 54.0]],
            right: [["eth", 45.75], ["usb_stack", 8.6], ["usb_stack", 27.3]],
        },
        cav_z: 27.0,
    },
    // v2.4.0：Raspberry Pi 5 —— 与 Pi 4 同外形（85×56，孔距 58×49，Ø2.7），但接口布局变了：
    //   · front：USB-C 11.2、micro HDMI 25.8 / 39.2（与 Pi 4 同边，位置略移）
    //   · right：网口 10.2（移到靠 USB-C 角）、USB 3.0 叠层 29.05、USB 2.0 叠层 47.0
    //   · 无 3.5mm 音频口；microSD / 电源键在 left 边（本工具只切接口带，未含）
    rpi5: {
        board_w: 85, board_h: 56, board_t: 1.5,
        mount_pitch_x: 58, mount_pitch_y: 49, mount_inset: 3.5, mount_dia: 2.7,
        ports: {
            front: [["usbc", 11.2], ["hdmi", 25.8], ["hdmi", 39.2]],
            right: [["eth", 10.2], ["usb_stack", 29.05], ["usb_stack", 47.0]],
        },
        cav_z: 27.0,
    },
    // v2.5.0：Raspberry Pi Zero 2 W —— 65×30 小板（板厚 1.6，官方 STEP 实测；机械图 RP-008358-DS 的 65 / 30 / 58 / 23 / 3.5 / 12.4 / 41.4 / 54 全部对上）：
    //   · 三个外部接口都在同一条长边（front，y=0）：mini HDMI 12.4、micro USB 41.4（数据 OTG）、micro USB 54.0（PWR）
    //   · 另一条长边是 40-pin GPIO（未开孔）；microSD 槽在 +x 短边、CSI 排线座在 −x 短边（本工具只切接口带，未含）
    //   · 接口带 [6.4, 13.0]（want = 1.6 + max_h 4.0 + 1.0）；cav_z 16.0 → 卡扣窗口带 14.8–17.4 在接口带上方
    //   · 外形 70.8×35.8×18.4；mini_hdmi 12.0×4.0 / micro_usb 8.8×3.2（STEP 实测口宽 11.2 / 8.0，板上高度 3.45 / 2.7，各留余量）
    zero2w: {
        board_w: 65, board_h: 30, board_t: 1.6,
        mount_pitch_x: 58, mount_pitch_y: 23, mount_inset: 3.5, mount_dia: 2.7,
        ports: {
            front: [["mini_hdmi", 12.4], ["micro_usb", 41.4], ["micro_usb", 54.0]],
        },
        cav_z: 16.0,
    },
};


/**
 * fc_enclosure 的 criteria → (ok, code) 纯函数。execute 与 e2e 共用，避免两边漂移。
 * press 闭合失败（重叠 / 未就位）归入 ENCLOSURE_FIT_FAILED（属于配合/闭合失败）。
 */
export function enclosureVerdict(info) {
    const a = asRecord(info);
    const crit = asRecord(a.criteria);
    if (asRecord(crit.fit).pass === false || asRecord(crit.holes).pass === false)
        return { ok: false, code: 'ENCLOSURE_FIT_FAILED' };
    if (asRecord(crit.snap).pass === false)
        return { ok: false, code: 'SNAP_NOT_ENGAGED' };
    if (asRecord(crit.press).pass === false)
        return { ok: false, code: 'ENCLOSURE_FIT_FAILED' };
    if (asRecord(crit.audit).pass === false)
        return { ok: false, code: 'ENCLOSURE_AUDIT_FAILED' };
    if (asRecord(crit.mesh).pass === false)
        return { ok: false, code: 'ENCLOSURE_MESH_FAILED' };
    if (a.all_pass !== true)
        return { ok: false, code: 'ENCLOSURE_FAILED' };
    return { ok: true, code: 'ENCLOSURE_PASS' };
}
