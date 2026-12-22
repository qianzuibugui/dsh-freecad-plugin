/**
 * dsh-freecad-plugin —— 无头通道（v2.9.0）。
 *
 * 与 GUI 通道（lib/rpc.js → addon XML-RPC → GUI 线程）**平行**的第二条传输：
 * Node spawn `freecadcmd.exe`（FreeCAD 安装自带的控制台二进制，不载 GUI）跑一次性脚本，
 * 从 stdout 解析结果标记。用于批处理 / CI / 无桌面会话场景；不替代 GUI 交互通道。
 *
 * 探针实测（FreeCAD 26.3，2026-12-21）沉淀的契约，改代码前必读：
 *   - freecadcmd 的 Python stdout 默认 **gbk**（中文 Windows）；PYTHONIOENCODING 环境变量
 *     对它**无效**（实测 encoding 仍是 gbk）——harness 必须在脚本内 sys.stdout.reconfigure。
 *     结果标记一律 json.dumps(ensure_ascii=True)（纯 ASCII），协议与编码彻底解耦。
 *   - **未捕获异常 exit code 仍是 0**——失败检测只能靠结果标记，不能靠 exit code；
 *     harness 自带 try/except，异常折成 {ok:false, error:traceback} 标记。
 *   - **重 stdout 下单次末尾 emit 可能丢标记**（v3.1.1 实测：6 文档循环 + 大量 OCCT 导出
 *     统计后只 emit 一次 → stdout 里标记缺失、连退出横幅都丢，回执折成 no_result 但活已干完；
 *     循环内逐次 emit 则稳定）。故 fc_hl_emit 走**双通道**：stdout 标记 + 同内容写
 *     `<script>.result.json`；父进程 stdout 无标记时从 result 文件恢复（meta.warning 注明）。
 *   - `freecadcmd doc.FCStd script.py`：文件参数先打开文档再跑脚本——批处理改既有文件的入口。
 *   - 无头进程 ViewObject 恒为 None：截图 / 选择 / ShapeColor 等 GUI-only 能力不可用
 *     （ShapeColor 直接 AttributeError）；ImportGui 报 "Cannot load Gui module in console application"。
 *   - stl / 3mf 是网格格式，Part.export 不支持（"File format not supported"）——
 *     必须走 MeshPart.meshFromShape + Mesh 写（与 GUI 通道 fc_export 的网格路径一致）。
 *   - Part / Sketcher / PartDesign（含 Origin + Z_Axis + PolarPattern）/ Spreadsheet /
 *     Assembly（JointObject + 求解器真的挪零件）/ 事务 / 存盘重开 全部无头可用。
 *
 * 纯函数（candidates / parse / buildScript）零 IO，可单测；headlessRun 不抛异常，
 * 所有失败折成 {ok:false, kind, error} 回执（与 rpc.js 同一纪律）。
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createUtf8Stream } from './rpc.js';

/** 结果标记前缀：脚本侧 print("FC_HL_JSON" + json)，传输侧按行扫描取最后一个。 */
export const HEADLESS_MARKER = 'FC_HL_JSON';

/**
 * headlessRun 的 kind → 回执信封 code（lib/envelope.js CODES 里的 HEADLESS_*）。
 * 未知 kind 折成 HEADLESS_INTERNAL（码表里一定有）——保证失败回执的 code 永远在码表内。
 * 单独导出，供 tool-specs 与 unit 测试共用（防止 kind 与 CODES 再次漂移）。
 */
export function headlessFailCode(kind) {
    switch (String(kind ?? '')) {
        case 'channel': return 'HEADLESS_CHANNEL';
        case 'timeout': return 'HEADLESS_TIMEOUT';
        case 'no_result': return 'HEADLESS_NO_RESULT';
        case 'spawn': return 'HEADLESS_SPAWN';
        case 'internal':
        default: return 'HEADLESS_INTERNAL';
    }
}

// 探测结果只缓存「找到了」的路径（与 rpc.js findPython 同一纪律）；没找到不缓存，
// 之后装好 FreeCAD 还能在下次调用时探到。
let cmdFound = null;

// v2.11.0 P2：同文档并发提醒。插件进程内记录正在跑的无头作业数（按 resolve 后的 doc 路径），
// 同一 .FCStd 并发启动时在回执里给 ⚠（不阻塞——用户可能就是要并发读；写会互相覆盖的风险必须可见）。
// 跨进程 / 用户同时在 GUI 里改同一文件无法在此感知，文档里仍要求调用方串行。
const activeDocJobs = new Map();

function docLockKey(p) {
    const abs = path.resolve(String(p));
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

/**
 * freecadcmd.exe 候选路径：config 覆盖 → 环境变量 → 从 freecadExe 推导（同目录）→
 * 安装目录扫描（Program Files / (x86) / %LOCALAPPDATA%\Programs 下 FreeCAD*\bin\）。
 * 与 launch.js freecadExeCandidates 同一套扫描逻辑，只是找 freecadcmd.exe。
 */
export function freecadCmdCandidates(cfgCmd, freecadExeHit, env = process.env) {
    const list = [];
    if (cfgCmd)
        list.push({ p: String(cfgCmd), source: 'config.freecadCmdExe' });
    if (env && env.FC_FREECAD_CMD)
        list.push({ p: String(env.FC_FREECAD_CMD), source: 'FC_FREECAD_CMD' });
    if (freecadExeHit && freecadExeHit.path) {
        list.push({
            p: path.join(path.dirname(freecadExeHit.path), 'freecadcmd.exe'),
            source: 'freecadExe 同目录推导',
        });
    }
    const bases = [];
    const pf = env ? env['ProgramFiles'] : undefined;
    const pf86 = env ? env['ProgramFiles(x86)'] : undefined;
    const local = env ? env.LOCALAPPDATA : undefined;
    if (pf)
        bases.push(pf);
    if (pf86 && pf86 !== pf)
        bases.push(pf86);
    if (local)
        bases.push(path.join(local, 'Programs'));
    for (const base of bases) {
        let names = [];
        try {
            names = readdirSync(base);
        }
        catch {
            names = [];
        }
        for (const name of names) {
            if (/^freecad/i.test(name)) {
                list.push({
                    p: path.join(base, name, 'bin', 'freecadcmd.exe'),
                    source: '安装目录扫描',
                });
            }
        }
    }
    return list;
}

/**
 * 找到第一个存在的 freecadcmd.exe。opts：{configured, freecadExeHit, env?, existsImpl?}
 * 返回 {path, source} | null（不抛）。
 */
export function findFreecadCmd(opts = {}) {
    if (cmdFound)
        return cmdFound;
    const exists = typeof opts.existsImpl === 'function' ? opts.existsImpl : existsSync;
    for (const c of freecadCmdCandidates(opts.configured, opts.freecadExeHit, opts.env)) {
        try {
            if (c.p && exists(c.p)) {
                cmdFound = { path: c.p, source: c.source };
                return cmdFound;
            }
        }
        catch {
            /* 下一个候选 */
        }
    }
    return null;
}

/** 测试钩子：清掉「找到了」缓存（单测用假候选跑探测逻辑）。 */
export function __resetFreecadCmdCache() {
    cmdFound = null;
}

/**
 * 纯解析：从 stdout 文本里找最后一个 FC_HL_JSON 标记行，解析其 JSON。
 * 返回解析结果 | null（无标记 / 解析失败都折成 null，由调用方给 no_result 回执）。
 */
export function parseHeadlessMarker(stdout) {
    const text = String(stdout ?? '');
    let parsed = null;
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line.startsWith(HEADLESS_MARKER))
            continue;
        try {
            parsed = JSON.parse(line.slice(HEADLESS_MARKER.length));
        }
        catch {
            /* 坏标记跳过，找下一个（理论上只有一个） */
        }
    }
    return parsed;
}

/**
 * 把用户脚本包进标准 harness：
 *   - stdout reconfigure utf-8（freecadcmd 默认 gbk，PYTHONIOENCODING 无效——脚本内自救）；
 *   - 提供 fc_hl_emit(obj)：打 FC_HL_JSON 标记（ensure_ascii=True，纯 ASCII 与编码解耦）；
 *   - try/except 包 exec：未捕获异常折成 {ok:false, error:traceback}（exit code 不可信）；
 *   - 跑完没 emit 过：补一条 {ok:true, note}（print 输出仍在 stdout 尾部可查）。
 * 用户源码以 **base64** 内嵌（⚠ 不能用 JSON 字符串字面量 + json.loads——Python 解析字面量时
 * 会把 \n 还原成真换行，json.loads 拿到的是裸源码直接报 Expecting value；base64 纯 ASCII、
 * 零转义问题、任意 UTF-8 往返安全）。
 */
export function buildHeadlessScript(userSource) {
    const b64 = Buffer.from(String(userSource ?? ''), 'utf8').toString('base64');
    return [
        '# fc_headless harness (dsh-freecad-plugin v2.9.0)',
        'import sys, json, traceback, base64',
        'try:',
        '    sys.stdout.reconfigure(encoding="utf-8", errors="replace")',
        'except Exception:',
        '    pass',
        '_FC_HL = {"emitted": False}',
        '_FC_RESULT = __file__ + ".result.json"',
        'def fc_hl_emit(obj):',
        '    _FC_HL["emitted"] = True',
        '    _line = "' + HEADLESS_MARKER + '" + json.dumps(obj, ensure_ascii=True, default=str)',
        '    print(_line)',
        '    try:',
        '        sys.stdout.flush()',
        '    except Exception:',
        '        pass',
        '    # v3.1.1 双通道：重 stdout 下 print 可能丢——同内容落盘，父进程可恢复',
        '    try:',
        '        with open(_FC_RESULT, "w", encoding="utf-8") as _fh:',
        '            _fh.write(_line)',
        '            _fh.flush()',
        '    except Exception:',
        '        pass',
        'USER_SOURCE = base64.b64decode("' + b64 + '").decode("utf-8")',
        '_NS = {"__name__": "__fc_headless__", "fc_hl_emit": fc_hl_emit}',
        'try:',
        '    exec(compile(USER_SOURCE, "<fc_headless code>", "exec"), _NS)',
        'except SystemExit:',
        '    raise',
        'except BaseException:',
        '    fc_hl_emit({"ok": False, "error": traceback.format_exc(limit=10)})',
        'if not _FC_HL["emitted"]:',
        '    fc_hl_emit({"ok": True, "result": None,',
        '                "note": "脚本跑完但没调 fc_hl_emit——结果见 stdout 尾部 print 输出"})',
    ].join('\n');
}

const DEFAULT_TIMEOUT_MS = 300000; // 与 fc_sketch / fc_partdesign 的默认 300s 一致

/**
 * 跑一个无头作业：spawn freecadcmd [doc.FCStd] script.py，等退出，解析标记。
 * opts：{userSource, cfgCmd, freecadExeHit, doc?, timeoutMs?, spawnImpl?, tmpImpl?, existsImpl?}
 *   - doc：可选 .FCStd 绝对路径（freecadcmd 文件参数，先开文档再跑脚本）；
 *   - spawnImpl / tmpImpl / existsImpl：测试接缝（host / unit 测试注入假 spawn / 假临时目录 /
 *     假 existsSync，不真跑进程、不依赖本机 FreeCAD 安装）。
 * 返回（不抛）：
 *   {ok:true, result:<标记 JSON>, meta:{ms, exitCode, stdoutTail, stderrTail, scriptPath}}
 *   {ok:false, kind:'channel'|'timeout'|'no_result'|'spawn'|'internal', error, meta?}
 */
export function headlessRun(opts = {}) {
    const userSource = String(opts.userSource ?? '');
    const timeoutMs = Math.min(1800000, Math.max(5000, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS));
    const hit = findFreecadCmd({
        configured: opts.cfgCmd,
        freecadExeHit: opts.freecadExeHit,
        existsImpl: opts.existsImpl,
    });
    if (!hit) {
        return Promise.resolve({
            ok: false,
            kind: 'channel',
            error: '未找到 freecadcmd.exe（无头通道不可用）',
            hint: '设 config.freecadCmdExe 指向 FreeCAD bin 目录下的 freecadcmd.exe（通常与 freecadExe 同目录），' +
                '或确认 FreeCAD 已安装；fc_health 的 headless 行会显示探测结果。',
        });
    }
    const docKey = opts.doc ? docLockKey(opts.doc) : null;
    let concurrentWarning = null;
    if (docKey) {
        const running = activeDocJobs.get(docKey) || 0;
        if (running > 0)
            concurrentWarning = '同一 .FCStd 已有 ' + String(running) + ' 个无头作业在跑——并发写可能互相覆盖，建议串行';
        activeDocJobs.set(docKey, running + 1);
    }
    const releaseDoc = () => {
        if (!docKey)
            return;
        const running = activeDocJobs.get(docKey) || 0;
        if (running <= 1)
            activeDocJobs.delete(docKey);
        else
            activeDocJobs.set(docKey, running - 1);
    };
    const warnPart = concurrentWarning ? { warning: concurrentWarning } : {};
    // 临时脚本文件：唯一名，跑完即删（失败也删——排查信息在回执的 stdout/stderr 尾部里）。
    const tmpDir = typeof opts.tmpImpl === 'function' ? opts.tmpImpl() : tmpdir();
    const scriptPath = path.join(tmpDir, 'fc-hl-' + Date.now() + '-' + process.pid + '-' +
        Math.random().toString(36).slice(2, 8) + '.py');
    const resultPath = scriptPath + '.result.json';
    try {
        writeFileSync(scriptPath, buildHeadlessScript(userSource), 'utf8');
    }
    catch (e) {
        releaseDoc();
        return Promise.resolve({
            ok: false,
            kind: 'internal',
            error: '临时脚本写入失败（' + scriptPath + '）: ' + (e instanceof Error ? e.message : String(e)),
        });
    }

    const args = [];
    if (opts.doc)
        args.push(String(opts.doc));
    args.push(scriptPath);

    return new Promise((resolve) => {
        const started = Date.now();
        let child;
        const spawnFn = typeof opts.spawnImpl === 'function' ? opts.spawnImpl : spawn;
        try {
            child = spawnFn(hit.path, args, {
                env: { ...process.env },
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
            });
        }
        catch (e) {
            safeUnlink(scriptPath);
            releaseDoc();
            resolve({
                ok: false,
                kind: 'spawn',
                error: 'spawn freecadcmd 失败（' + hit.path + '）: ' + (e instanceof Error ? e.message : String(e)),
                ...warnPart,
            });
            return;
        }
        let out = '';
        let err = '';
        let settled = false;
        let killer = null;
        const finish = (r) => {
            if (settled)
                return;
            settled = true;
            if (killer)
                clearTimeout(killer);
            safeUnlink(scriptPath);
            safeUnlink(resultPath);
            releaseDoc();
            resolve(r);
        };
        // 兜底闸：到点 kill（freecadcmd 是独立进程，kill 不影响用户 GUI）。
        killer = setTimeout(() => {
            try {
                child.kill();
            }
            catch {
                /* 已退出 */
            }
            finish({
                ok: false,
                kind: 'timeout',
                error: '无头进程超时（' + String(timeoutMs) + 'ms），已终止',
                hint: '检查脚本是否有死循环 / 超大布尔；长活拆小步，或显式给更大的 timeout（上限 1800s）。',
                meta: { ms: Date.now() - started, stdoutTail: out.slice(-1500), stderrTail: err.slice(-800), ...warnPart },
            });
        }, timeoutMs);
        const outStream = createUtf8Stream((t) => {
            out += t;
        });
        const errStream = createUtf8Stream((t) => {
            err += t;
        });
        child.stdout.on('data', (d) => outStream.write(d));
        child.stdout.on('end', () => outStream.end());
        child.stderr.on('data', (d) => errStream.write(d));
        child.stderr.on('end', () => errStream.end());
        child.on('error', (e) => finish({
            ok: false,
            kind: 'spawn',
            error: 'freecadcmd 无法启动（' + hit.path + '）: ' + (e instanceof Error ? e.message : String(e)),
            hint: '确认路径存在且可执行；设 config.freecadCmdExe 可覆盖。',
        }));
        child.on('close', (code) => {
            outStream.end();
            errStream.end();
            let parsed = parseHeadlessMarker(out);
            let recovered = false;
            if (parsed === null) {
                // v3.1.1：stdout 标记丢了（重 stdout 实测缺陷）→ 从 result 文件恢复。
                try {
                    const fromFile = parseHeadlessMarker(readFileSync(resultPath, 'utf8'));
                    if (fromFile !== null) {
                        parsed = fromFile;
                        recovered = true;
                    }
                }
                catch {
                    /* 没有 result 文件：脚本死在 harness 之前，走 no_result */
                }
            }
            if (parsed === null) {
                // 没有标记：脚本崩溃在 harness 之前 / 用户代码里 sys.exit / freecadcmd 自身失败。
                // exit code 实测不可信（未捕获异常也回 0），所以只给尾部信息。
                finish({
                    ok: false,
                    kind: 'no_result',
                    error: '脚本没有产出结果标记（exit ' + String(code) + '）',
                    meta: {
                        ms: Date.now() - started,
                        exitCode: code,
                        stdoutTail: out.slice(-1500),
                        stderrTail: err.slice(-800),
                        ...warnPart,
                    },
                });
                return;
            }
            finish({
                ok: true,
                result: parsed,
                meta: {
                    ms: Date.now() - started,
                    exitCode: code,
                    exe: hit.path,
                    stdoutTail: out.slice(-1500),
                    stderrTail: err.slice(-800),
                    ...(recovered ? { warning: 'stdout 标记缺失，结果已从 result 文件恢复（harness 双通道）' } : {}),
                    ...warnPart,
                },
            });
        });
    });
}

function safeUnlink(p) {
    try {
        unlinkSync(p);
    }
    catch {
        /* 已不在 */
    }
}

/**
 * fc_health 用的 best-effort 探测：只 existsSync，不 spawn（拉起进程 ~2s，诊断不该等）。
 * 返回 {found, path?, source?, error?}。
 */
export function probeFreecadCmd(opts = {}) {
    const hit = findFreecadCmd(opts);
    if (!hit)
        return { found: false, error: 'freecadcmd.exe 未找到' };
    return { found: true, path: hit.path, source: hit.source };
}
