#!/usr/bin/env node
/**
 * dsh-freecad-plugin —— v3.0.0 npm pack 内容门（release.yml gates 用，也可本机跑）。
 *
 * `npm pack --dry-run --json` 列出将进 tarball 的文件，断言关键条目都在：
 * 入口（index.js / client.js）、配置（lib/config.js）、技能与 references、docs、locale、
 * 以及 CHANGELOG / README。缺任何一条 → exit 1（防止 files 白名单改漏后发出残包）。
 */
import { execFileSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED_FILES = [
    'package.json',
    'index.js',
    'client.js',
    'lib/config.js',
    'README.md',
    'README.en.md',
    'CHANGELOG.md',
];
const REQUIRED_PREFIXES = [
    'lib/',
    'runtime/',
    'skills/freecad-modeling/references/',
    'docs/',
    'locale/',
];

function main() {
    let files;
    try {
        // npm 入口：npm script 里跑有 npm_execpath（直接 execFile，无 shell）；
        // 直接 node 跑则走 PATH 上的 npm——Windows 用 execSync（cmd /c），避开
        // 「args + shell:true」的 DEP0190 警告与 npm.cmd 的 EINVAL。
        const npmExec = process.env.npm_execpath;
        let out;
        if (npmExec) {
            out = execFileSync(process.execPath, [npmExec, 'pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 120_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
        }
        else {
            out = execSync('npm pack --dry-run --json', { cwd: ROOT, encoding: 'utf8', timeout: 120_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
        }
        const parsed = JSON.parse(out);
        const entry = Array.isArray(parsed) ? parsed[0] : parsed;
        files = (entry.files || []).map((f) => String(f.path || '')).filter(Boolean);
    }
    catch (e) {
        process.stderr.write('npm pack --dry-run 失败：' + String(e instanceof Error ? e.message : e) + '\n');
        process.exit(1);
    }
    if (files.length === 0) {
        process.stderr.write('pack 清单为空——检查 package.json files 字段。\n');
        process.exit(1);
    }
    const missing = [];
    for (const f of REQUIRED_FILES) {
        if (!files.includes(f))
            missing.push(f);
    }
    for (const p of REQUIRED_PREFIXES) {
        if (!files.some((f) => f.startsWith(p)))
            missing.push(p + '…');
    }
    if (missing.length) {
        process.stderr.write('pack 缺关键条目：' + missing.join(', ') + '（共 ' + files.length + ' 个文件）\n');
        process.exit(1);
    }
    process.stdout.write('pack-check PASS · ' + files.length + ' 个文件，关键条目齐全\n');
}

main();