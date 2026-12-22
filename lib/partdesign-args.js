/**
 * dsh-freecad-plugin —— fc_partdesign 模板参数校验（v3.0.1，对齐 cam-args.js / enclosure-args.js 的做法）。
 *
 * 纯函数、零依赖：host 侧在发 RPC 之前把非法模板参数折成 INVALID_ARGS；
 * 脚本端（lib/scripts/partdesign.js 的 templateParams 校验）同样再校验一遍（双保险）。
 * 从 lib/tools/partdesign.js 的 execute 内联块原样迁出（消息逐字不变——host/e2e 断言依赖）。
 */
export const PARTDESIGN_TEMPLATES = Object.freeze(['flange', 'bracket', 'plate', 'standoff']);

/**
 * @param {unknown} rawTemplate args.template
 * @param {object} args 工具入参
 * @returns {{ error: string } | { params: object }}
 */
export function validateTemplateParams(rawTemplate, args) {
    const a = args !== null && typeof args === 'object' ? args : {};
    const tpl = String(rawTemplate ?? '').toLowerCase();
    if (!PARTDESIGN_TEMPLATES.includes(tpl))
        return { error: 'action=template 需要 template: flange（法兰盘）| bracket（L 形支架）| plate（矩形安装板）| standoff（圆柱隔柱）' };
    const num = (v, d) => (v === undefined || v === null ? d : Number(v));
    if (tpl === 'flange') {
        const od = num(a.outer_dia, 80), idd = num(a.inner_dia, 0), th = num(a.thickness, 10);
        const n = num(a.bolt_count, 0), bc = num(a.bolt_circle_dia, 0), bd = num(a.bolt_dia, 0);
        if (![od, idd, th, n, bc, bd].every(Number.isFinite))
            return { error: 'flange 模板尺寸必须是数字（outer_dia / inner_dia / thickness / bolt_count / bolt_circle_dia / bolt_dia）。' };
        if (!(od > 0))
            return { error: 'flange 需要 outer_dia > 0（mm）。' };
        if (idd < 0 || idd >= od)
            return { error: 'flange 的 inner_dia 须满足 0 ≤ inner_dia < outer_dia（收到 ' + String(idd) + ' / ' + String(od) + '）。' };
        if (!(th > 0))
            return { error: 'flange 需要 thickness > 0（mm）。' };
        if (!Number.isInteger(n) || n < 0 || n > 64)
            return { error: 'flange 的 bolt_count 必须是 0–64 的整数（收到 ' + String(a.bolt_count) + '）。' };
        if (n > 0) {
            if (!(bc > 0) || !(bd > 0))
                return { error: 'flange bolt_count>0 需要 bolt_circle_dia 和 bolt_dia（都 > 0）。' };
            if (bc + bd >= od)
                return { error: 'flange 螺栓孔超出外圆：需 bolt_circle_dia + bolt_dia < outer_dia。' };
            if (idd > 0 && bc - bd <= idd)
                return { error: 'flange 螺栓孔侵入内孔：需 bolt_circle_dia − bolt_dia > inner_dia。' };
        }
        return { params: { outer_dia: od, inner_dia: idd, thickness: th, bolt_count: n, bolt_circle_dia: bc, bolt_dia: bd } };
    }
    if (tpl === 'bracket') {
        const L = num(a.length, 60), W = num(a.width, 40), H = num(a.height, 40);
        const T = num(a.thickness, 6), hd = num(a.hole_dia, 6), n = num(a.hole_count, 2);
        if (![L, W, H, T, hd, n].every(Number.isFinite))
            return { error: 'bracket 模板尺寸必须是数字（length / width / height / thickness / hole_dia / hole_count）。' };
        if (!(L > 0) || !(W > 0) || !(H > 0) || !(T > 0))
            return { error: 'bracket 需要 length / width / height / thickness 都 > 0（mm）。' };
        if (H <= T)
            return { error: 'bracket 的 height 必须 > thickness（立壁高度 = height − thickness；收到 ' + String(H) + ' / ' + String(T) + '）。' };
        if (T >= W)
            return { error: 'bracket 的 thickness 必须 < width（立壁要落在底板上；收到 ' + String(T) + ' / ' + String(W) + '）。' };
        if (!Number.isInteger(n) || n < 0 || n > 8)
            return { error: 'bracket 的 hole_count 必须是 0–8 的整数（收到 ' + String(a.hole_count) + '）。' };
        if (n > 0) {
            if (!(hd > 0))
                return { error: 'bracket hole_count>0 需要 hole_dia > 0（mm）。' };
            if (hd >= W - 2 * T)
                return { error: 'bracket 的 hole_dia 须 < width − 2 × thickness（孔要避开立壁）。' };
            if (L / (n + 1) <= hd)
                return { error: 'bracket 安装孔太密：需 length / (hole_count + 1) > hole_dia。' };
        }
        return { params: { length: L, width: W, height: H, thickness: T, hole_dia: hd, hole_count: n } };
    }
    if (tpl === 'plate') {
        const L = num(a.length, 80), W = num(a.width, 60), T = num(a.thickness, 6);
        const hd = num(a.hole_dia, 6), inset = num(a.hole_inset, 8), cb = num(a.center_bore_dia, 0);
        if (![L, W, T, hd, inset, cb].every(Number.isFinite))
            return { error: 'plate 模板尺寸必须是数字（length / width / thickness / hole_dia / hole_inset / center_bore_dia）。' };
        if (!(L > 0) || !(W > 0) || !(T > 0))
            return { error: 'plate 需要 length / width / thickness 都 > 0（mm）。' };
        if (!(hd > 0))
            return { error: 'plate 需要 hole_dia > 0（mm）。' };
        if (!(inset > 0))
            return { error: 'plate 需要 hole_inset > 0（mm）。' };
        if (2 * inset <= hd)
            return { error: 'plate 需 2 × hole_inset > hole_dia（角孔不重叠；收到 hole_inset=' + String(inset) + ' / hole_dia=' + String(hd) + '）。' };
        if (L - 2 * inset <= hd)
            return { error: 'plate 需 length − 2 × hole_inset > hole_dia（收到 length=' + String(L) + '）。' };
        if (W - 2 * inset <= hd)
            return { error: 'plate 需 width − 2 × hole_inset > hole_dia（收到 width=' + String(W) + '）。' };
        if (cb < 0)
            return { error: 'plate 的 center_bore_dia 须 ≥ 0（0 = 无中心孔；收到 ' + String(cb) + '）。' };
        if (cb > 0) {
            if (cb >= Math.min(L, W))
                return { error: 'plate 的 center_bore_dia 须 < min(length, width)（收到 ' + String(cb) + '）。' };
            const corner = Math.sqrt((L / 2 - inset) ** 2 + (W / 2 - inset) ** 2);
            if (corner <= (hd + cb) / 2)
                return { error: 'plate 中心孔与角孔重叠：需 sqrt((length/2−inset)² + (width/2−inset)²) > (hole_dia + center_bore_dia) / 2。' };
        }
        return { params: { length: L, width: W, thickness: T, hole_dia: hd, hole_inset: inset, center_bore_dia: cb } };
    }
    // standoff
    const od = num(a.outer_dia, 10), idd = num(a.inner_dia, 4), H = num(a.height, 12);
    if (![od, idd, H].every(Number.isFinite))
        return { error: 'standoff 模板尺寸必须是数字（outer_dia / inner_dia / height）。' };
    if (!(od > 0))
        return { error: 'standoff 需要 outer_dia > 0（mm）。' };
    if (!(H > 0))
        return { error: 'standoff 需要 height > 0（mm）。' };
    if (idd < 0 || idd >= od)
        return { error: 'standoff 的 inner_dia 须满足 0 ≤ inner_dia < outer_dia（收到 ' + String(idd) + ' / ' + String(od) + '）。' };
    return { params: { outer_dia: od, inner_dia: idd, height: H } };
}