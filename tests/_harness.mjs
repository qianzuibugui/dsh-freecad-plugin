/**
 * 共享测试 harness：t / ta 注册与执行、失败收集、汇总打印、退出码、--filter 子串过滤。
 *
 * 从 tests/unit.mjs / docs.mjs / e2e-headless.mjs 的手写样板提炼，输出格式与原来逐字兼容：
 *   - 断言过程：✓ / ✗ 测试名 → stderr
 *   - 汇总：'LABEL: N passed, M failed' → stdout；失败逐条 '  ✗ 原因' 后 exit 1；
 *     全过可选打印 doneMarker（如 UNIT_DONE / DOCS_DONE）后 exit 0。
 *   - e2e 检查式：expect(k, cond, detail) 不抛、失败收集进 failures；say(k, v) 打 '· k: v'。
 *
 * 用法：node tests/unit.mjs [--filter=子串 | --filter 子串]
 * 过滤只影响本次运行的断言计数；docs.mjs 等 spawn 子测试时不传 --filter，计数仍为全量。
 */

// ── --filter：按测试名子串过滤（支持 --filter=xx 与 --filter xx 两种写法）──
const argv = process.argv.slice(2);
let filter = '';
{
    const eq = argv.find((a) => a.startsWith('--filter='));
    if (eq)
        filter = eq.slice('--filter='.length);
    else {
        const i = argv.indexOf('--filter');
        if (i >= 0 && argv[i + 1])
            filter = argv[i + 1];
    }
}

let passed = 0;
const failures = [];
const asyncQueue = [];

const matches = (name) => !filter || name.includes(filter);

/** 同步断言：立即执行，异常捕获收集（原 unit.mjs 的 t）。 */
export const t = (name, fn) => {
    if (!matches(name))
        return;
    try {
        fn();
        passed++;
        console.error('✓ ' + name);
    }
    catch (e) {
        failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
        console.error('✗ ' + name);
    }
};

/** 异步断言：注册进队列，由 drainAsync() 按注册序统一 await（原 unit.mjs 的 ta）。 */
export const ta = (name, fn) => {
    if (matches(name))
        asyncQueue.push([name, fn]);
};

/** 按注册序 await 全部已注册异步断言（队列空则 no-op；可重复调用）。 */
export async function drainAsync() {
    const queue = asyncQueue.splice(0, asyncQueue.length);
    for (const [name, fn] of queue) {
        try {
            await fn();
            passed++;
            console.error('✓ ' + name);
        }
        catch (e) {
            failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
            console.error('✗ ' + name);
        }
    }
}

/** 检查式断言（e2e 用）：不抛；失败收集进 failures（detail 截 300），成功打 ✓。 */
export const expect = (k, cond, detail) => {
    if (!cond)
        failures.push(k + (detail ? ': ' + String(detail).slice(0, 300) : ''));
    else
        console.error('✓ ' + k);
};

/** 进度输出：'· k: v' → stderr（值截 200）。 */
export const say = (k, v) => console.error('· ' + k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 200));

/**
 * 汇总 + 退出码（原各文件末尾样板）。
 * opts.label：汇总行标签（默认 'UNIT' → 'UNIT: N passed, M failed'）
 * opts.doneMarker：全过之后打印的标记行（如 'UNIT_DONE'；不给则不打印）
 * opts.failLine / opts.passLine：失败 / 全过的自定义汇总行（字符串或函数；覆盖 label 风格）
 * 失败明细恒以 '  ✗ ' 前缀逐条打印。
 */
export function summarize(opts = {}) {
    const { label = 'UNIT', doneMarker = null, failLine = null, passLine = null } = opts;
    const resolve = (v, fallback) => (typeof v === 'function' ? v() : (v !== null && v !== undefined ? v : fallback));
    console.log('');
    if (failures.length) {
        console.log(resolve(failLine, label + ': ' + String(passed) + ' passed, ' + String(failures.length) + ' failed'));
        for (const f of failures)
            console.log('  ✗ ' + f);
        process.exit(1);
    }
    console.log(resolve(passLine, label + ': ' + String(passed) + ' passed, 0 failed'));
    if (doneMarker)
        console.log(doneMarker);
    process.exit(0);
}

/** 当前统计（调试 / 断言用）。 */
export const stats = () => ({ passed, failed: failures.length, filter });

export { failures, passed };