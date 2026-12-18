/**
 * XML-RPC 通道：Node 工具 → 随包 Python helper（runtime/fc_rpc.py，xmlrpc.client stdlib）
 * → FreeCADMCP addon（127.0.0.1:9875）。
 *
 * Node 无内置 XML-RPC；helper 子进程模式最稳，每次调用 ~200–400ms（解释器启动占大头），可接受。
 * Python 探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH 上的 python。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RPC_HELPER = path.join(HERE, '..', 'runtime', 'fc_rpc.py');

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

/**
 * 一次 RPC 调用。返回 helper 的 JSON：{ok, result} 或 {ok:false, error, kind}。
 * 本函数**不抛异常**——所有失败都折算成 {ok:false} 回执，由工具层决定怎么呈现。
 */
export async function rpcCall(method, args = [], opts = {}) {
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 30000);
    const python = opts.python || findPython();
    const payload = JSON.stringify({
        method,
        args: Array.isArray(args) ? args : [args],
        timeout_ms: timeoutMs,
        ...(opts.host ? { host: String(opts.host) } : {}),
        ...(opts.port ? { port: Number(opts.port) } : {}),
    });
    return await new Promise((resolve) => {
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
            done({ ok: false, kind: 'timeout', error: 'helper 进程超时（' + timeoutMs + 'ms），已终止' });
        }, timeoutMs + 8000);
        child.stdout.on('data', (d) => {
            out += d;
        });
        child.stderr.on('data', (d) => {
            err += d;
        });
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

function msg(e) {
    return e instanceof Error ? e.message : String(e);
}
