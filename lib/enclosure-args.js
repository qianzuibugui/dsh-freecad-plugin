/**
 * dsh-freecad-plugin —— fc_enclosure 的 host 层参数校验（v2.7.0）。
 *
 * 目的：在生成 / 执行 Python 之前把非法参数拦下来，统一返回 INVALID_ARGS，
 * 不让 FreeCAD 里抛 traceback；几何质量门（fit / holes / snap / audit / mesh）
 * 仍由 enclosureScript 在真实几何上测。
 *
 * 本文件是纯函数、无 IO，tests/unit.mjs 直接调用；PORT_SIZES 同时被
 * scripts.js 用来生成 Python 端的 PORT_SIZES（单一真源）。
 */

export const EDGE_NAMES = Object.freeze(['front', 'back', 'left', 'right']);

/**
 * 接口 → 开孔尺寸 [沿边宽, 高] mm。
 * 单一真源：enclosureScript 用它生成 Python 的 PORT_SIZES，host 校验也用它。
 */
export const PORT_SIZES = Object.freeze({
    usbc: Object.freeze([9.5, 4.0]),
    usb_c: Object.freeze([9.5, 4.0]),
    hdmi: Object.freeze([8.0, 5.5]),
    micro_hdmi: Object.freeze([8.0, 5.5]),
    hdmi_full: Object.freeze([15.5, 6.5]),
    mini_hdmi: Object.freeze([12.0, 4.0]),
    micro_usb: Object.freeze([8.8, 3.2]),
    audio: Object.freeze([7.5, 7.0]),
    jack: Object.freeze([7.5, 7.0]),
    eth: Object.freeze([17.0, 14.0]),
    rj45: Object.freeze([17.0, 14.0]),
    ethernet: Object.freeze([17.0, 14.0]),
    usb: Object.freeze([27.0, 14.0]),
    usb_stacked: Object.freeze([27.0, 14.0]),
    usba: Object.freeze([13.5, 6.0]),
    usb_stack: Object.freeze([15.0, 16.5]),
});

// 数值参数 → 默认值（仅当显式参数与预设都没有给时用）。board_w/h 与 mount_pitch_x/y 没有默认值。
const DEFAULTS = {
    board_t: 1.5,
    mount_inset: 3.5,
    mount_dia: 2.75,
    wall: 2.4,
    floor: 2.4,
    clearance: 0.5,
    standoff_h: 5.0,
    standoff_od: 6.0,
    pilot_dia: 2.2,
    cav_z: 16.0,
    snap_gap: 0.8,
    snap_hook: 2.0,
    snap_lip: 0.5,
    snap_lead_in: 1.0,
    corner_radius: 2.4,
    seam_chamfer: 0.5,
    port_clearance: 0.4,
    port_fillet: 0.8,
    port_chamfer: 0.4,
    notch_width: 8.0,
    notch_height: 1.2,
};
const REQUIRED = ['board_w', 'board_h', 'mount_pitch_x', 'mount_pitch_y'];
const NUMERIC_KEYS = [...REQUIRED, ...Object.keys(DEFAULTS)];
// 这些参数允许 0（描述里明确「0 = 关闭」）。
const ZERO_OK = new Set(['corner_radius', 'seam_chamfer', 'port_clearance', 'port_fillet', 'port_chamfer']);

// Python 端用的 snake_case → host 侧 execute / enclosureScript 用的 camelCase。
const CAMEL = {
    board_w: 'boardW',
    board_h: 'boardH',
    board_t: 'boardT',
    mount_pitch_x: 'pitchX',
    mount_pitch_y: 'pitchY',
    mount_inset: 'inset',
    mount_dia: 'mountDia',
    wall: 'wall',
    floor: 'floor',
    clearance: 'clearance',
    standoff_h: 'standoffH',
    standoff_od: 'standoffOd',
    pilot_dia: 'pilotDia',
    cav_z: 'cavZ',
    snap_gap: 'snapGap',
    snap_hook: 'snapHook',
    snap_lip: 'snapLip',
    snap_lead_in: 'snapLeadIn',
    corner_radius: 'cornerRadius',
    seam_chamfer: 'seamChamfer',
    port_clearance: 'portClearance',
    port_fillet: 'portFillet',
    port_chamfer: 'portChamfer',
    notch_width: 'notchWidth',
    notch_height: 'notchHeight',
};

const show = (v) => {
    try {
        const j = JSON.stringify(v);
        return j === undefined ? String(v) : j;
    }
    catch {
        return String(v);
    }
};

/** 数字或数字字符串 → 有限 number；其余（NaN / Infinity / 布尔 / 空串 / 数组…）→ null。 */
function toFiniteNumber(raw) {
    if (typeof raw === 'number')
        return Number.isFinite(raw) ? raw : null;
    if (typeof raw === 'string' && raw.trim() !== '') {
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

/**
 * 校验并规范化 fc_enclosure 的参数。
 *
 * @param {object} args 工具入参（可含数字字符串；ports / snap_sides 可含 JSON 字符串）
 * @param {object} [preset] BOARD_PRESETS 里对应的预设（显式参数优先）
 * @returns {{ error: string } | { value: object }} 失败时 error 为中文原因（可拼多条）；
 *   成功时 value 可直接展开给 enclosureScript()。
 */
export function validateEnclosureArgs(args, preset) {
    const a = args && typeof args === 'object' ? args : {};
    const P = preset && typeof preset === 'object' ? preset : {};
    const errors = [];
    const nums = {};
    const missing = [];

    for (const key of NUMERIC_KEYS) {
        let raw = a[key];
        if (raw === undefined || raw === null)
            raw = P[key];
        if (raw === undefined || raw === null)
            raw = DEFAULTS[key];
        if (raw === undefined || raw === null) {
            missing.push(key);
            continue;
        }
        const n = toFiniteNumber(raw);
        if (n === null) {
            errors.push(key + ' 必须是有限数值（收到 ' + show(raw) + '）');
            continue;
        }
        if (ZERO_OK.has(key) ? n < 0 : n <= 0) {
            errors.push(key + ' 必须' + (ZERO_OK.has(key) ? ' ≥ 0' : ' > 0') + '（收到 ' + String(n) + '）');
            continue;
        }
        nums[key] = n;
    }
    if (missing.length)
        errors.unshift('需要 board 预设名（rpi4b / rpi5 / zero2w），或 board_w/h + mount_pitch_x/y（缺: ' + missing.join(', ') + '）');

    // 结构关系：底孔必须小于铜柱外径（否则铜柱被底孔切没）。
    if (nums.pilot_dia !== undefined && nums.standoff_od !== undefined && nums.pilot_dia >= nums.standoff_od)
        errors.push('pilot_dia 必须 < standoff_od（' + nums.pilot_dia + ' ≥ ' + nums.standoff_od + '）');

    // 安装孔必须落在板内（孔边缘不越出板边）。
    if (nums.mount_inset !== undefined && nums.mount_dia !== undefined) {
        for (const [axis, pitch, size] of [['X', 'mount_pitch_x', 'board_w'], ['Y', 'mount_pitch_y', 'board_h']]) {
            if (nums[pitch] === undefined || nums[size] === undefined)
                continue;
            const lo = nums.mount_inset - nums.mount_dia / 2.0;
            const hi = nums.mount_inset + nums[pitch] + nums.mount_dia / 2.0;
            if (lo < -1e-9 || hi > nums[size] + 1e-9)
                errors.push('安装孔越界: ' + axis + ' 方向 [mount_inset - mount_dia/2, mount_inset + ' + pitch + ' + mount_dia/2] = [' +
                    lo.toFixed(2) + ', ' + hi.toFixed(2) + '] mm，板边 0–' + nums[size] + ' mm');
        }
    }

    // ---- ports：对象 → 每条边 [type, pos] 数组 ----
    let portsRaw = a.ports;
    if (portsRaw === undefined || portsRaw === null)
        portsRaw = P.ports;
    if (portsRaw === undefined || portsRaw === null)
        portsRaw = {};
    if (typeof portsRaw === 'string') {
        try {
            portsRaw = JSON.parse(portsRaw);
        }
        catch {
            errors.push('ports 不是合法 JSON（如 {"front":[["usbc",11.5]]}）');
            return { error: errors.join('；') };
        }
    }
    if (portsRaw === null || typeof portsRaw !== 'object' || Array.isArray(portsRaw)) {
        errors.push('ports 必须是对象：{"front":[["usbc",11.2]],"right":[["eth",10.2]]}');
        return { error: errors.join('；') };
    }
    const normPorts = {};
    for (const edge of Object.keys(portsRaw)) {
        if (!EDGE_NAMES.includes(edge)) {
            errors.push('不认识的边: ' + edge + '（front | back | left | right）');
            continue;
        }
        const list = portsRaw[edge];
        if (!Array.isArray(list)) {
            errors.push('ports.' + edge + ' 必须是数组：[["usbc", 11.2], ...]');
            continue;
        }
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const ent = list[i];
            if (!Array.isArray(ent) || ent.length !== 2) {
                errors.push('ports.' + edge + '[' + i + '] 需要 [type, pos] 两元数组');
                continue;
            }
            const type = typeof ent[0] === 'string' ? ent[0].toLowerCase() : '';
            if (!type || !Object.prototype.hasOwnProperty.call(PORT_SIZES, type)) {
                errors.push('不认识的接口类型: ' + String(ent[0]) + '（支持: ' + Object.keys(PORT_SIZES).sort().join(', ') + '）');
                continue;
            }
            const pos = toFiniteNumber(ent[1]);
            if (pos === null) {
                errors.push('ports.' + edge + '[' + i + '] 的位置必须是有限数值（收到 ' + show(ent[1]) + '）');
                continue;
            }
            const w = PORT_SIZES[type][0];
            const span = edge === 'front' || edge === 'back' ? nums.board_w : nums.board_h;
            if (span !== undefined && (pos - w / 2 < -1e-9 || pos + w / 2 > span + 1e-9)) {
                errors.push('接口开窗越界: ' + edge + ' ' + type + ' pos=' + pos + '（窗口 ' +
                    (pos - w / 2).toFixed(2) + '–' + (pos + w / 2).toFixed(2) + ' mm，板边 0–' + span + ' mm）');
                continue;
            }
            out.push([type, pos]);
        }
        normPorts[edge] = out;
    }
    // 同一条边上的开窗区间不能重叠（都从同一个 z0 起，区间重叠即 cutter 重叠）。
    for (const edge of EDGE_NAMES) {
        const items = (normPorts[edge] || []).map(([type, pos]) => {
            const w = PORT_SIZES[type][0];
            return { type, pos, lo: pos - w / 2, hi: pos + w / 2 };
        }).sort((p, q) => p.lo - q.lo);
        for (let i = 1; i < items.length; i++) {
            const prev = items[i - 1];
            const cur = items[i];
            if (cur.lo < prev.hi - 1e-9)
                errors.push('接口开窗重叠: ' + edge + ' ' + prev.type + '@' + prev.pos + ' 与 ' + cur.type + '@' + cur.pos +
                    '（窗口重叠 ' + (prev.hi - cur.lo).toFixed(2) + ' mm）');
        }
    }

    // ---- snap_sides：auto 或逗号列表 ----
    const snapSpec = a.snap_sides === undefined || a.snap_sides === null
        ? 'auto' : String(a.snap_sides).trim().toLowerCase();
    let snapSides = 'auto';
    if (snapSpec !== '' && snapSpec !== 'auto') {
        const sides = [];
        for (const piece of snapSpec.replace(/;/g, ',').split(',')) {
            const s = piece.trim().toLowerCase();
            if (!s)
                continue;
            if (!EDGE_NAMES.includes(s)) {
                errors.push('不认识的卡扣边: ' + s + '（front | back | left | right）');
                continue;
            }
            if (!sides.includes(s))
                sides.push(s);
        }
        if (sides.length === 0)
            errors.push('snap_sides 不能为空（auto 或 front/back/left/right 逗号列表）');
        else
            snapSides = sides.join(',');
    }

    // ---- snap_sides 与接口带冲突：卡扣窗口带必须抬到接口带上方 ----
    const closure = String(a.closure ?? 'snap').toLowerCase();
    if (closure === 'snap' && errors.length === 0 &&
        nums.board_w !== undefined && nums.board_h !== undefined && nums.board_t !== undefined &&
        nums.standoff_h !== undefined && nums.floor !== undefined && nums.cav_z !== undefined) {
        const bt = nums.floor + nums.standoff_h + nums.board_t;
        let pz1 = bt;
        for (const edge of EDGE_NAMES)
            for (const [type] of normPorts[edge] || [])
                pz1 = Math.max(pz1, bt + PORT_SIZES[type][1]);
        const z0 = nums.floor + nums.cav_z - 1.0 - 2.6;
        if (z0 <= pz1 + 1e-9) {
            const need = nums.standoff_h + (pz1 - nums.floor) + 4.0;
            errors.push('snap_sides 与接口带冲突：内腔太矮（接口开孔带顶 ' + pz1.toFixed(2) +
                ' ≥ 卡扣窗口底 ' + z0.toFixed(2) + '）；加大 cav_z（当前 ' + nums.cav_z +
                '，建议 ≥ ' + need.toFixed(1) + '）');
        }
    }

    if (errors.length)
        return { error: errors.join('；') };

    const value = {
        board: String(a.board ?? ''),
        closure,
        ports: normPorts,
        snapSides,
        fingerNotch: a.finger_notch !== false,
    };
    for (const key of NUMERIC_KEYS)
        value[CAMEL[key]] = nums[key];
    return { value };
}
