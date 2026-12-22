/**
 * fc_health 的 FEM 工具链探测（v2.11.0「降本」）。
 *
 * 背景：FEM 探测走 execute_code 占 GUI 线程（5s 超时），每次 fc_health 都探一遍既慢又
 * 可能把 GUI 线程卡住。v2.11.0 起：
 *   - 结果按 TTL 缓存（默认 5 分钟）；只缓存「探测成功」的结果——临时失败不钉死；
 *   - GUI 忙（quiescent=false，或 gui_dispatch.state 为 busy / stuck）时跳过 execute_code 探测；
 *   - 缓存命中优先于「GUI 忙」判定：之前探到的工具链事实仍然有效。
 * 纯依赖注入（rpc / now / ttlMs），便于单测不连 FreeCAD。
 */
import { asRecord } from './_shared.js';
import { femProbeScript } from '../scripts/doc.js';

export const FEM_PROBE_TTL_MS = 5 * 60 * 1000;

/** 小缓存：get() 过期 / 空 → null；set(value) 记下当前时间；clear() 清空。 */
export function createFemProbeCache(ttlMs = FEM_PROBE_TTL_MS, now = () => Date.now()) {
    let entry = null;
    return {
        ttlMs,
        get() {
            if (entry && now() - entry.at < ttlMs)
                return entry.value;
            return null;
        },
        set(value) {
            entry = { at: now(), value };
            return value;
        },
        clear() {
            entry = null;
        },
    };
}

/** FEM 探测事实 → 文本行（缓存命中时也能还原同一行）。 */
export function femLineFor(fem) {
    const f = asRecord(fem);
    if (f.probed === true)
        return 'FEM 工具链: ccx=' + String(f.ccx ?? '未找到') + ' · gmsh=' + String(f.gmsh ?? '未找到');
    if (f.error)
        return 'FEM 工具链: ' + String(f.error);
    return 'FEM 工具链: 探测跳过';
}

/**
 * 探测 FEM 工具链。返回 { fem, line }：
 *   fem  {probed:true, ccx, gmsh} | {probed:false, error}
 *   line 给 fc_health 文本用的一行
 * 缓存命中时 fem 带 cached:true（能力矩阵只看 probed/ccx/gmsh，不受影响）。
 */
export async function probeFemToolchain({ rpc, status, cache, ttlMs, now } = {}) {
    const c = cache ?? createFemProbeCache(ttlMs, now);
    const cached = c.get();
    if (cached)
        return { fem: { ...cached, cached: true }, line: femLineFor(cached) };

    const s = asRecord(status);
    const gdState = String(asRecord(s.gui_dispatch).state ?? '');
    const busy = s.quiescent === false || gdState === 'busy' || gdState === 'stuck';
    if (busy) {
        const fem = { probed: false, error: 'GUI 忙，已跳过探测（不占 GUI 线程）' };
        return { fem, line: 'FEM 工具链: 跳过探测（GUI 忙，稍后再 fc_health）' };
    }

    const probe = await rpc('execute_code', [femProbeScript(), null, false], 5000);
    if (!probe.ok) {
        const fem = { probed: false, error: '探测失败（GUI 忙？）' };
        return { fem, line: 'FEM 工具链: 探测失败（' + String(probe.error).slice(0, 60) + '，GUI 忙？）' };
    }
    const pRes = asRecord(probe.result);
    const pTxt = String(pRes.message ?? '') + '\n' + String(pRes.output ?? '');
    const m = pTxt.match(/FC_FEM_PROBE(\{.*\})/);
    if (!m) {
        const fem = { probed: false, error: '无探测输出' };
        return { fem, line: 'FEM 工具链: 无探测输出' };
    }
    try {
        const info = asRecord(JSON.parse(m[1]));
        const fem = { probed: true, ccx: info.ccx ?? null, gmsh: info.gmsh ?? null };
        c.set(fem);
        return { fem, line: femLineFor(fem) };
    }
    catch {
        const fem = { probed: false, error: '探测输出解析失败' };
        return { fem, line: 'FEM 工具链: 探测输出解析失败' };
    }
}
