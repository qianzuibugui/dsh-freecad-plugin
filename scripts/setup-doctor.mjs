#!/usr/bin/env node
/**
 * dsh-freecad-plugin —— v3.0.0 setup doctor CLI。
 *
 * 只读诊断：Node / bundle / 版本一致性 / FreeCAD.exe / freecadcmd / Python /
 * addon 目录 / RPC / exportsDir / git。**不下载、不安装、不改 profile、不访问外网**
 * （RPC 只连配置的本地地址）。判定逻辑在 lib/setup-doctor.js（diagnoseSetup），
 * 这里只做探测适配与格式化，便于 unit 测试纯逻辑。
 *
 * 用法：
 *   node scripts/setup-doctor.mjs            # 人读输出；有 fail → exit 1
 *   node scripts/setup-doctor.mjs --json     # 机器可读 { ok, checks, summary }
 *
 * 可选覆盖（CLI 读不到 DSH profile 配置卡，用环境变量镜像同名默认值）：
 *   DSH_FREECAD_EXE / DSH_FREECADCMD / DSH_PYTHON / DSH_EXPORTS_DIR
 *   DSH_RPC_HOST（默认 127.0.0.1）/ DSH_RPC_PORT（默认 9875）
 *
 * 退出码：0 = 无 fail；1 = 有 fail；2 = 参数错误。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { findFreeCADExe, detectAddonDir, isLegacyAddonDir, probePort } from '../lib/launch.js';
import { probeFreecadCmd } from '../lib/headless.js';
import { findPython, rpcCall, disposeDaemons } from '../lib/rpc.js';
import { diagnoseSetup } from '../lib/setup-doctor.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function parseArgs(argv) {
    const opts = { json: false };
    for (const a of argv) {
        if (a === '--json')
            opts.json = true;
        else if (a === '-h' || a === '--help')
            opts.help = true;
        else
            throw new Error('不认识的参数：' + a + '（支持 --json / --help）');
    }
    return opts;
}

/** CHANGELOG.md 顶部 `## [x.y.z]` 版本。 */
function changelogVersion() {
    try {
        const text = readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
        const m = /\[\s*(\d+\.\d+\.\d+)\s*\]/.exec(text);
        return m ? m[1] : null;
    }
    catch {
        return null;
    }
}

function pkgFacts() {
    try {
        const p = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        return { name: String(p.name || ''), version: String(p.version || ''), engines: p.engines || null };
    }
    catch {
        return null;
    }
}

/** git 状态：不可用（无 git / 非仓库）→ { available: false }。 */
function gitFacts() {
    const run = (args) => {
        try {
            const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 8000, windowsHide: true });
            return r.status === 0 ? String(r.stdout || '').trim() : null;
        }
        catch {
            return null;
        }
    };
    const porcelain = run(['status', '--porcelain']);
    if (porcelain === null)
        return { available: false };
    const aheadOut = run(['rev-list', '--count', '@{u}..HEAD']);
    let ahead = 0;
    if (aheadOut !== null && /^\d+$/.test(aheadOut))
        ahead = Number(aheadOut);
    return { available: true, clean: porcelain.length === 0, ahead };
}

function pythonFacts() {
    const py = findPython();
    if (!py)
        return { found: null };
    // findPython 兜底返回裸 'python'（PATH 名）——用 --version 实验证一次。
    let verified = false;
    try {
        const r = spawnSync(py, ['--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
        verified = r.status === 0;
    }
    catch {
        verified = false;
    }
    return { found: py, pythonVerified: verified };
}

async function rpcFacts(host, port) {
    const portOpen = await probePort(host, port, 1500);
    let ping = null;
    if (portOpen) {
        try {
            const res = await rpcCall('ping', [], { host, port, timeoutMs: 8000 });
            if (res && res.ok) {
                const s = (res.result && typeof res.result === 'object') ? res.result : {};
                ping = { ok: true, addonVersion: s.addon_version ?? null, protocolVersion: s.protocol_version ?? null };
            }
            else {
                ping = { ok: false, error: String((res && res.error) || '无回执') };
            }
        }
        catch (e) {
            ping = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
    }
    return { host, port, portOpen, ping };
}

function format(report, json) {
    if (json) {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        return;
    }
    const tag = { ok: 'PASS', warn: 'WARN', fail: 'FAIL' };
    for (const c of report.checks) {
        process.stdout.write('[' + (tag[c.state] || c.state) + '] ' + c.id + ' — ' + c.detail + '\n');
        if (c.fix && c.state !== 'ok')
            process.stdout.write('        fix: ' + c.fix + '\n');
    }
    const s = report.summary;
    process.stdout.write('\nsetup:check ' + (s.ok ? 'PASS' : 'FAIL') +
        ' · ' + String(s.total) + ' 项（ok ' + String(s.okCount) + ' / warn ' + String(s.warnCount) +
        ' / fail ' + String(s.failCount) + '）' +
        (s.failed.length ? ' · 未过：' + s.failed.join(', ') : '') + '\n');
}

async function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    }
    catch (e) {
        process.stderr.write(String(e instanceof Error ? e.message : e) + '\n');
        process.exit(2);
    }
    if (opts.help) {
        process.stdout.write('用法：node scripts/setup-doctor.mjs [--json] [--help]\n' +
            '环境变量覆盖：DSH_FREECAD_EXE / DSH_FREECADCMD / DSH_PYTHON / DSH_EXPORTS_DIR / DSH_RPC_HOST / DSH_RPC_PORT\n' +
            '退出码：0 无 fail · 1 有 fail · 2 参数错误\n');
        process.exit(0);
    }

    const host = String(process.env.DSH_RPC_HOST || '127.0.0.1');
    const portRaw = Number(process.env.DSH_RPC_PORT || 9875);
    const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 9875;

    const exeCfg = process.env.DSH_FREECAD_EXE || '';
    const exeHit = findFreeCADExe(exeCfg);
    const cmdProbe = probeFreecadCmd({ configured: process.env.DSH_FREECADCMD || '', freecadExeHit: exeHit });
    const addonDir = detectAddonDir();
    const exportsCfg = String(process.env.DSH_EXPORTS_DIR || '');

    const pkg = pkgFacts();
    const facts = {
        nodeVersion: process.version,
        enginesNode: (pkg && pkg.engines && typeof pkg.engines.node === 'string') ? pkg.engines.node : null,
        pkg,
        changelogVersion: changelogVersion(),
        paths: {
            freecadExe: { found: exeHit },
            freecadCmd: { probe: cmdProbe },
            python: pythonFacts(),
            addonDir: { dir: addonDir, legacy: isLegacyAddonDir(addonDir) },
            exportsDir: { configured: exportsCfg, exists: exportsCfg ? existsSync(exportsCfg) : false },
        },
        rpc: await rpcFacts(host, port),
        git: gitFacts(),
    };

    const report = diagnoseSetup(facts);
    try {
        disposeDaemons();
    }
    catch {
        /* 看护退出失败不影响诊断结果 */
    }
    format(report, opts.json);
    process.exit(report.ok ? 0 : 1);
}

main().catch((e) => {
    process.stderr.write('setup-doctor 内部错误：' + String(e instanceof Error ? e.stack : e) + '\n');
    process.exit(1);
});