/**
 * dsh-freecad-plugin —— fc_cam 参数校验（v2.15.0 P2 · CAM 平面立铣）。
 *
 * 纯函数、零依赖：host 侧在发 RPC 之前把非法参数折成 INVALID_ARGS（对齐 enclosure-args.js 的做法）。
 * 「只关注平面立铣」= 2.5D 平底立铣刀：op ∈ face / pocket / profile；
 * 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 转台不在本工具面内（见 docs/PLAN-v2.15.md §0.3）。
 */

export const CAM_OPS = Object.freeze(['face', 'pocket', 'profile']);
export const CAM_SIDES = Object.freeze(['outside', 'inside']);
/** 进给 / 转速默认值（mm/min、rpm）——e2e 与单测共用同一口径。 */
export const CAM_FEED_DEFAULTS = Object.freeze({ xy: 900, z: 450, rapidXY: 3000, rapidZ: 1500, spindle: 6000 });
/** spindle_dir → FreeCAD ToolController.SpindleDir 枚举（实测 ['Forward','Reverse','None']）。 */
export const CAM_SPINDLE_DIR = Object.freeze({ cw: 'Forward', ccw: 'Reverse' });

function positiveNumber(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : NaN;
}

/**
 * 校验 fc_cam 参数。
 * @param {object} args 工具入参
 * @returns {{ error: string } | { value: object }}
 */
export function validateCamArgs(args) {
    const a = args !== null && typeof args === 'object' ? args : {};
    const op = String(a.op ?? '').toLowerCase();
    if (!CAM_OPS.includes(op))
        return { error: 'op 只支持 face / pocket / profile（平面立铣 2.5D），收到: ' + String(a.op ?? '') };
    const model = a.model !== null && a.model !== undefined ? String(a.model) : '';
    if (!model.trim())
        return { error: 'model 必填（被加工对象名；提供 pocket 底面 / profile 侧壁 / 包围盒 = stock）' };
    const depth = positiveNumber(a.depth);
    if (Number.isNaN(depth))
        return { error: 'depth 必填且为正数（mm，自 stock 顶面起的切削深度）' };
    const toolDia = positiveNumber(a.tool_dia);
    if (Number.isNaN(toolDia))
        return { error: 'tool_dia 必填且为正数（平底立铣刀直径 mm）' };

    let stepover = null;
    if (a.stepover !== undefined && a.stepover !== null && a.stepover !== '') {
        stepover = Number(a.stepover);
        if (!Number.isFinite(stepover) || stepover <= 0 || stepover > 95)
            return { error: 'stepover 必须是 1–95 的百分数' };
        if (op === 'profile')
            return { error: 'stepover 仅用于 face / pocket（profile 走轮廓 + 精加工参数）' };
    }
    let stepdown = null;
    if (a.stepdown !== undefined && a.stepdown !== null && a.stepdown !== '') {
        stepdown = positiveNumber(a.stepdown);
        if (Number.isNaN(stepdown))
            return { error: 'stepdown 必须为正数（mm，轴向每刀切深）' };
    }
    let side = null;
    if (a.side !== undefined && a.side !== null && a.side !== '') {
        side = String(a.side).toLowerCase();
        if (!CAM_SIDES.includes(side))
            return { error: 'side 只支持 outside / inside' };
        if (op !== 'profile')
            return { error: 'side 仅用于 profile' };
    }
    let faces = null;
    if (a.faces !== undefined && a.faces !== null && a.faces !== '') {
        if (op === 'face')
            return { error: 'face 不需要 faces（铣 stock 顶面，不选面）' };
        if (!Array.isArray(a.faces))
            return { error: 'faces 必须是面名数组（如 ["Face5"]）' };
        faces = a.faces.map((f) => String(f));
        for (const f of faces) {
            if (!/^Face\d+$/.test(f))
                return { error: '非法面名: ' + f + '（期望 FaceN）' };
        }
    }

    const feedXY = positiveOr(a.feed_xy, CAM_FEED_DEFAULTS.xy);
    if (Number.isNaN(feedXY))
        return { error: 'feed_xy 必须为正数（mm/min）' };
    const feedZ = positiveOr(a.feed_z, CAM_FEED_DEFAULTS.z);
    if (Number.isNaN(feedZ))
        return { error: 'feed_z 必须为正数（mm/min）' };
    const rapidXY = positiveOr(a.rapid_xy, CAM_FEED_DEFAULTS.rapidXY);
    if (Number.isNaN(rapidXY))
        return { error: 'rapid_xy 必须为正数（mm/min）' };
    const rapidZ = positiveOr(a.rapid_z, CAM_FEED_DEFAULTS.rapidZ);
    if (Number.isNaN(rapidZ))
        return { error: 'rapid_z 必须为正数（mm/min）' };
    const spindle = positiveOr(a.spindle, CAM_FEED_DEFAULTS.spindle);
    if (Number.isNaN(spindle))
        return { error: 'spindle 必须为正数（rpm）' };

    const spindleDirRaw = a.spindle_dir !== undefined && a.spindle_dir !== null && a.spindle_dir !== ''
        ? String(a.spindle_dir).toLowerCase() : 'cw';
    if (!Object.prototype.hasOwnProperty.call(CAM_SPINDLE_DIR, spindleDirRaw))
        return { error: 'spindle_dir 只支持 cw / ccw' };

    const post = a.post !== undefined && a.post !== null && String(a.post).trim() ? String(a.post).trim() : 'generic';
    const jobName = a.job_name !== undefined && a.job_name !== null && String(a.job_name).trim()
        ? String(a.job_name).trim() : null;
    const gcodePath = a.gcode_path !== undefined && a.gcode_path !== null && String(a.gcode_path).trim()
        ? String(a.gcode_path).trim() : null;
    const toolNumber = a.tool_number !== undefined && a.tool_number !== null && a.tool_number !== ''
        ? positiveNumber(a.tool_number) : 1;
    if (Number.isNaN(toolNumber))
        return { error: 'tool_number 必须为正整数' };

    return {
        value: {
            op, model: model.trim(), depth, toolDia, toolNumber, stepover, stepdown, side, faces,
            feedXY, feedZ, rapidXY, rapidZ, spindle, spindleDir: CAM_SPINDLE_DIR[spindleDirRaw],
            post, jobName, gcodePath,
        },
    };
}

function positiveOr(v, dflt) {
    if (v === undefined || v === null || v === '')
        return dflt;
    return positiveNumber(v);
}
