/**
 * XML-RPC 通道：Node 工具 → 随包 Python helper（runtime/fc_rpc*.py，xmlrpc.client stdlib）
 * → FreeCADMCP addon（127.0.0.1:9875）。
 *
 * Node 无内置 XML-RPC，所以经 helper 子进程。两种模式：
 *   1) 持久 daemon（优先）：每个 host:port 一个常驻 fc_rpc_daemon.py，行分隔 JSON
 *      请求/响应、id 关联并发，省掉每调 ~200-400ms 的解释器启动；
 *   2) 一次性（回退）：fc_rpc.py，每调 spawn——daemon 起不来时用，语义完全一致。
 * 两条路径都**不抛异常**：所有失败折算成 {ok:false} 回执，由工具层决定怎么呈现。
 * Python 探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH 上的 python。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RPC_HELPER = path.join(HERE, '..', 'runtime', 'fc_rpc.py');
export const RPC_DAEMON = path.join(HERE, '..', 'runtime', 'fc_rpc_daemon.py');

function pythonCandidates() {
    const list = [];
    if (process.env.FC_PYTHON) list.push(process.env.FC_PYTHON);
    const local = process.env.LOCALAPPDATA;
    if (local) {
        for (const v of ['Python314', 'Python313', 'Python312', 'Python311', 'Python310']) {
            list.push(path.join(local, 'Programs', 'Python', v, 'python.exe'));
        }
    }
    const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
    for (const v of ['Python313', 'Python312', 'Python311', 'Python310']) {
        list.push(path.join(programFiles, v, 'python.exe'));
    }
    list.push('C:\\Python313\\python.exe', 'C:\\Python312\\python.exe', 'C:\\Python311\\python.exe');
    return list;
}

// 探测结果只缓存"找到了"的路径（宿主进程长-lived，每次调用重扫 ~10 个 existsSync 没必要）；
// 都找不到时不缓存 'python'——之后装好 Python 还能在下次调用时探到。
let pythonFound = null;

/** 找到第一个存在的 Python；都找不到时返回 'python'（交给 PATH，失败信息由 error 事件给出）。 */
export function findPython() {
    if (pythonFound)
        return pythonFound;
    for (const p of pythonCandidates()) {
        try {
            if (p && existsSync(p)) {
                pythonFound = p;
                return p;
            }
        }
        catch {
            /* 下一个候选 */
        }
    }
    return 'python';
}

function msg(e) {
    return e instanceof Error ? e.message : String(e);
}

/**
 * v2.7.0：子进程 stdout/stderr 的 UTF-8 增量解码器。
 * data 事件给的是 Buffer；一个多字节字符（中文 / ✓）的字节序列可能跨两个 chunk。
 * 逐 chunk String(d) 会各自解码成 U+FFFD——StringDecoder 会保留未完成的字节到下一个 chunk。
 * 已是字符串的 chunk（流 setEncoding 时）原样透传。
 */
export function createUtf8Stream(onText) {
    const decoder = new StringDecoder('utf8');
    return {
        write(chunk) {
            const s = typeof chunk === 'string' ? chunk : decoder.write(chunk);
            if (s)
                onText(s);
        },
        end() {
            const s = decoder.end();
            if (s)
                onText(s);
        },
    };
}

// ─────────────────────────── 持久 daemon 管理 ───────────────────────────

const daemons = new Map(); // "host:port" → daemon state
let remoteWarned = false;

/** 把 daemon 退役：拒绝所有挂起请求、移出映射（下次调用自动重建）。 */
function retireDaemon(state, error) {
    if (!state.alive)
        return;
    state.alive = false;
    if (daemons.get(state.key) === state)
        daemons.delete(state.key);
    for (const resolve of state.pending.values())
        resolve({ ok: false, kind: 'connection', error });
    state.pending.clear();
    try {
        state.child.kill();
    }
    catch {
        /* 已退出 */
    }
}

/** 插件卸载 / 热重载时退役全部 daemon，避免留下孤儿进程。 */
export function disposeDaemons() {
    for (const state of [...daemons.values()])
        retireDaemon(state, '插件卸载，daemon 已退役');
}

function startDaemon(key, python, host, port) {
    const child = spawn(python, [RPC_DAEMON], {
        env: {
            ...process.env,
            FC_RPC_HOST: String(host),
            FC_RPC_PORT: String(port),
            PYTHONIOENCODING: 'utf-8',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
    });
    // ⚠ unref：子进程句柄默认 ref 住父进程事件循环——daemon 等 stdin、父进程等 daemon，
    // 短命脚本（e2e）会跑完后永不退出。unref 后宿主自然退出，daemon 随 stdin EOF 收工；
    // 另有 process.on('exit') 兜底 kill。
    child.unref();
    const state = {
        key,
        child,
        alive: true,
        pending: new Map(), // id → done 回调
        nextId: 1,
        buf: '',
        stderrTail: '',
    };
    const ingestStdout = (text) => {
        state.buf += text;
        let idx;
        while ((idx = state.buf.indexOf('\n')) >= 0) {
            const line = state.buf.slice(0, idx);
            state.buf = state.buf.slice(idx + 1);
            if (!line.trim())
                continue;
            let resp;
            try {
                resp = JSON.parse(line);
            }
            catch {
                continue;
            }
            // ⚠ 只取不删：删除交给 done() 做（done 里 delete 成功才 resolve）。
            // 这里先删会让 done 的 delete 落空 → resolve 永不执行 → 调用方永久挂起。
            const done = state.pending.get(resp.id);
            if (done) {
                done(resp);
            }
        }
    };
    const stdoutStream = createUtf8Stream(ingestStdout);
    const stderrStream = createUtf8Stream((text) => {
        state.stderrTail = (state.stderrTail + text).slice(-500);
    });
    child.stdout.on('data', (d) => stdoutStream.write(d));
    child.stdout.on('end', () => stdoutStream.end());
    child.stderr.on('data', (d) => stderrStream.write(d));
    child.stderr.on('end', () => stderrStream.end());
    child.on('error', (e) =>
        retireDaemon(state, 'daemon 启动失败（' + python + '）: ' + msg(e)));
    child.on('close', () =>
        retireDaemon(state, 'daemon 进程已退出' +
            (state.stderrTail ? ' | stderr: ' + state.stderrTail : '')));
    child.stdin.on('error', () => {
        /* helper 可能已退出，close 事件会收尾 */
    });
    daemons.set(key, state);
    return state;
}

// 宿主进程退出时清理所有 daemon（Windows 上管道断裂也会让 daemon 见 EOF 退出，这是双保险）
process.on('exit', () => {
    for (const state of daemons.values()) {
        try {
            state.child.kill();
        }
        catch {
            /* 已退出 */
        }
    }
});

/**
 * 持久 daemon 调用。daemon 起不来时返回 null（调用方回退一次性模式）；
 * 起了之后无论成败都回回执（含 timeout/connection 错误，daemon 自动重建）。
 */
function daemonCall(key, python, host, port, method, args, timeoutMs) {
    let state = daemons.get(key);
    if (!state || !state.alive) {
        try {
            state = startDaemon(key, python, host, port);
        }
        catch {
            return null; // spawn 失败 → 回退一次性（错误信息更详细）
        }
    }
    if (!state.alive)
        return null;
    const id = state.nextId++;
    return new Promise((resolve) => {
        let killer = null;
        const done = (r) => {
            if (killer)
                clearTimeout(killer);
            if (state.pending.delete(id))
                resolve(r);
        };
        state.pending.set(id, done);
        // 兜底闸：daemon 自己的 socket timeout 之外再留 8s，到点视为不可信、杀掉重建。
        killer = setTimeout(() => {
            done({ ok: false, kind: 'timeout', error: 'daemon 无响应（' + String(timeoutMs) + 'ms），已终止待重建' });
            retireDaemon(state, 'daemon 因超时被终止');
        }, timeoutMs + 8000);
        try {
            state.child.stdin.write(JSON.stringify({ id, method, args, timeout_ms: timeoutMs }) + '\n');
        }
        catch (e) {
            done({ ok: false, kind: 'internal', error: 'daemon stdin 写入失败: ' + msg(e) });
            retireDaemon(state, 'daemon stdin 写入失败');
        }
    });
}

/** 当前活跃的持久 daemon（供 fc_health 诊断通道状态）。返回 [{key, alive}]。 */
export function channelStatus() {
    const out = [];
    for (const [key, state] of daemons)
        out.push({ key, alive: !!state.alive });
    return out;
}

/**
 * v0.10.0 主动看护：探活**已存在**的 daemon（只探 map 里有的，不新起——保持懒重建语义）。
 * 对每个 daemon 发一次短超时 ping：
 *   - 超时无响应 = daemon 挂起（事件循环卡死）→ 退役（下次调用自动重建）；
 *   - 有响应（哪怕 {ok:false}，如 addon 不可达但 daemon 活着）= daemon 正常，不动它。
 * addon 是否可达不是 daemon 的错，所以只有"完全不应答"才退役。
 * 返回 [{key, alive, responsive}]。本函数不抛异常。
 */
export async function pingDaemons(timeoutMs = 3000) {
    const out = [];
    for (const [key, state] of [...daemons.entries()]) {
        if (!state.alive) {
            out.push({ key, alive: false, responsive: false });
            continue;
        }
        // v2.1.1：有在途请求时跳过这一轮探活。长 execute_code 占着 GIL，3s 的 ping 回不来；
        // 照旧判「挂起」会退役一个其实还在干活的 daemon，连累正在等结果的调用报 RPC_FAILED
        // （而 addon 里的任务其实会成功完成）。在途请求有自己的兜底闸（daemonCall 的
        // timeoutMs + 8s 会退役），看护不用插手。
        if (state.pending.size > 0) {
            out.push({ key, alive: true, responsive: null, skipped: 'busy' });
            continue;
        }
        const id = state.nextId++;
        const resp = await new Promise((resolve) => {
            let settled = false;
            let killer = null;
            const done = (r) => {
                if (settled)
                    return;
                settled = true;
                if (killer)
                    clearTimeout(killer);
                if (state.pending.delete(id))
                    resolve(r);
            };
            killer = setTimeout(() => done(null), timeoutMs);
            state.pending.set(id, done);
            try {
                state.child.stdin.write(JSON.stringify({ id, method: 'ping', args: [], timeout_ms: timeoutMs }) + '\n');
            }
            catch {
                done(null);
            }
        });
        const responsive = resp !== null;
        if (!responsive && state.alive && state.pending.size > 0) {
            // 探活发出后又有新请求进来（被它挡住了 GIL）→ 同样别退役。
            out.push({ key, alive: true, responsive: null, skipped: 'busy' });
            continue;
        }
        if (!responsive)
            retireDaemon(state, '看护探活超时（' + String(timeoutMs) + 'ms 无响应），daemon 疑似挂起，已退役待重建');
        out.push({ key, alive: state.alive, responsive });
    }
    return out;
}

// ─────────────────────────── 一次性调用（回退路径） ───────────────────────────

function rpcCallOnce(method, args, opts) {
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 30000);
    const python = opts.python || findPython();
    const payload = JSON.stringify({
        method,
        args,
        timeout_ms: timeoutMs,
        ...(opts.host ? { host: String(opts.host) } : {}),
        ...(opts.port ? { port: Number(opts.port) } : {}),
    });
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(python, [RPC_HELPER], {
                env: {
                    ...process.env,
                    FC_RPC_HOST: String(opts.host || '127.0.0.1'),
                    FC_RPC_PORT: String(opts.port || 9875),
                    PYTHONIOENCODING: 'utf-8',
                },
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
            });
        }
        catch (e) {
            resolve({ ok: false, kind: 'internal', error: 'spawn 失败: ' + msg(e) });
            return;
        }
        let out = '';
        let err = '';
        let settled = false;
        let killer = null;
        const done = (r) => {
            if (!settled) {
                settled = true;
                if (killer)
                    clearTimeout(killer);
                resolve(r);
            }
        };
        // 兜底闸：helper 自身 timeout 之外再留 8s 余量，到点 kill。
        killer = setTimeout(() => {
            try {
                child.kill();
            }
            catch {
                /* 已退出 */
            }
            done({ ok: false, kind: 'timeout', error: 'helper 进程超时（' + String(timeoutMs) + 'ms），已终止' });
        }, timeoutMs + 8000);
        const outStream = createUtf8Stream((text) => {
            out += text;
        });
        const errStream = createUtf8Stream((text) => {
            err += text;
        });
        child.stdout.on('data', (d) => outStream.write(d));
        child.stdout.on('end', () => outStream.end());
        child.stderr.on('data', (d) => errStream.write(d));
        child.stderr.on('end', () => errStream.end());
        child.on('error', (e) => {
            done({ ok: false, kind: 'connection', error: '无法启动 Python（' + python + '）: ' + msg(e) });
        });
        child.on('close', (code) => {
            const lines = out.split('\n').map((s) => s.trim()).filter(Boolean);
            const last = lines.length ? lines[lines.length - 1] : '';
            try {
                const parsed = JSON.parse(last);
                // helper 报失败但 stderr 有内容时带上尾部——RPC Fault / 内部异常的排查信息都在那。
                if (parsed && parsed.ok === false && err.trim())
                    parsed.error = String(parsed.error ?? '') + ' | stderr: ' + String(err).trim().slice(-300);
                done(parsed);
            }
            catch {
                done({
                    ok: false,
                    kind: 'internal',
                    error: 'helper 输出无法解析（exit ' + String(code) + '）: ' +
                        (last || String(err).trim().slice(-300) || '无输出'),
                });
            }
        });
        try {
            child.stdin.on('error', () => {
                /* helper 可能已退出，close 事件会收尾 */
            });
            child.stdin.write(payload);
            child.stdin.end();
        }
        catch (e) {
            done({ ok: false, kind: 'internal', error: 'stdin 写入失败: ' + msg(e) });
        }
    });
}

/**
 * 一次 RPC 调用。返回 helper 的 JSON：{ok, result} 或 {ok:false, error, kind}。
 * 优先走持久 daemon；daemon 起不来时回退一次性 spawn。本函数**不抛异常**。
 */
export async function rpcCall(method, args = [], opts = {}) {
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 30000);
    const host = String(opts.host || '127.0.0.1');
    const port = Number(opts.port) > 0 ? Number(opts.port) : 9875;
    const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (!loopback && !remoteWarned) {
        remoteWarned = true;
        console.warn('[dsh-freecad] rpcHost=' + host + ' 不是本机回环地址：XML-RPC 无认证，请确认网络可信。');
    }
    const python = opts.python || findPython();
    const key = host + ':' + String(port);
    const argList = Array.isArray(args) ? args : [args];

    const viaDaemon = await daemonCall(key, python, host, port, method, argList, timeoutMs);
    if (viaDaemon)
        return viaDaemon;
    return rpcCallOnce(method, argList, { ...opts, host, port, python, timeoutMs });
}

/** 测试钩子：tests/unit.mjs 用假 state 验证看护逻辑（不连真 daemon）。 */
export const __test = { daemons };
