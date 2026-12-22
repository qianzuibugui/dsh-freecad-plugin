#!/usr/bin/env node
/**
 * dsh-freecad-plugin —— v3.0.0 发布门禁（纯本地，不 publish、不 push）。
 *
 * 把发布前必须过的检查收成一个命令，CI（release.yml）与本机共用：
 *   1. 版本三处一致：package.json == CHANGELOG 顶部 [x.y.z] == market-entry versions[0]
 *      （给了 --expect <version> 时三者还必须等于它）；
 *   2. npm run docs:check 无漂移（README / DETAIL / MATRIX 工具表与 manifest 一致）；
 *   3. unit / host / docs 三层测试全绿（都不需要 FreeCAD）。
 *
 * 用法：
 *   node scripts/release-check.mjs                  # 全量门禁
 *   node scripts/release-check.mjs --expect 3.0.0  # 额外要求版本 = 3.0.0
 *   node scripts/release-check.mjs --json          # 机器可读
 *
 * 退出码：0 = 全过；1 = 任一失败；2 = 参数错误。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const NODE = process.execPath;

function parseArgs(argv) {
    const opts = { expect: null, json: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--json')
            opts.json = true;
        else if (a === '--expect') {
            opts.expect = String(argv[++i] || '');
            if (!opts.expect)
                throw new Error('--expect 需要一个版本号参数');
        }
        else
            throw new Error('不认识的参数：' + a + '（支持 --expect <version> / --json）');
    }
    return opts;
}

function run(script, args = []) {
    const r = spawnSync(NODE, [path.join(ROOT, script), ...args], {
        cwd: ROOT, encoding: 'utf8', timeout: 600_000, windowsHide: true,
    });
    return { code: r.status === null ? 1 : r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}

function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    }
    catch (e) {
        process.stderr.write(String(e instanceof Error ? e.message : e) + '\n');
        process.exit(2);
    }

    const gates = [];
    const gate = (id, ok, detail) => {
        gates.push({ id, ok, detail });
        process.stdout.write('[' + (ok ? 'PASS' : 'FAIL') + '] ' + id + ' — ' + detail + '\n');
    };

    // 1) 版本三处一致
    try {
        const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const version = String(pkg.version || '');
        if (!/^\d+\.\d+\.\d+$/.test(version))
            throw new Error('package.json version 不是 semver：' + version);
        const cl = /\[\s*(\d+\.\d+\.\d+)\s*\]/.exec(readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'));
        const changelogVersion = cl ? cl[1] : null;
        const market = JSON.parse(readFileSync(path.join(ROOT, 'docs/market-entry.json'), 'utf8'));
        const marketVersion = market && Array.isArray(market.versions) && market.versions[0]
            ? String(market.versions[0].version || '') : null;
        const mismatches = [];
        if (changelogVersion !== version)
            mismatches.push('CHANGELOG 顶部 ' + String(changelogVersion) + ' ≠ ' + version);
        if (marketVersion !== version)
            mismatches.push('market-entry versions[0] ' + String(marketVersion) + ' ≠ ' + version);
        if (opts.expect && version !== opts.expect)
            mismatches.push('--expect ' + opts.expect + ' ≠ package.json ' + version);
        gate('version', mismatches.length === 0,
            mismatches.length ? mismatches.join('；') : 'package.json = CHANGELOG = market-entry = ' + version);
    }
    catch (e) {
        gate('version', false, String(e instanceof Error ? e.message : e));
    }

    // 2) docs:check
    const dc = run('scripts/docs-gen.mjs', ['--check']);
    gate('docs:check', dc.code === 0, dc.code === 0 ? '无漂移' : 'docs:check 失败（exit ' + dc.code + '），跑 npm run docs:gen 后重试');

    // 3) 三层测试
    for (const t of ['tests/unit.mjs', 'tests/host.mjs', 'tests/docs.mjs']) {
        const r = run(t);
        const tail = r.out.trim().split('\n').filter(Boolean).slice(-2).join(' | ');
        gate(t.replace('tests/', '').replace('.mjs', ''), r.code === 0, r.code === 0 ? tail : '失败（exit ' + r.code + '）：' + tail);
    }

    const failed = gates.filter((g) => !g.ok);
    const ok = failed.length === 0;
    if (opts.json) {
        process.stdout.write(JSON.stringify({ ok, gates }, null, 2) + '\n');
    }
    else {
        process.stdout.write('\nrelease:check ' + (ok ? 'PASS' : 'FAIL') +
            ' · ' + String(gates.length) + ' 门' + (failed.length ? ' · 未过：' + failed.map((g) => g.id).join(', ') : '') + '\n');
    }
    process.exit(ok ? 0 : 1);
}

main();