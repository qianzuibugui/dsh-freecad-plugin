#!/usr/bin/env node
/**
 * tests/out 清理脚本（v2.11.0 P2）。
 *
 * 背景：e2e 每次导出都会生成 `fc_plugin_test_<YYYYMMDD-HHMMSS>.*` 与 `snapshots/*_<stamp>*`，
 * 已 gitignore 但没人清——实测累计 363 个文件 / 17.7 MB。
 *
 * 口径：按文件名里的时间戳 `YYYYMMDD-HHMMSS` 分组，**保留最近 N 次**（默认 3），
 * 更早的时间戳文件删除；没有时间戳的固定名产物（日志 / headless_e2e.* / fc_td_e2e.* 等）
 * 每次运行都会被覆盖，不参与清理。只动 tests/out 下文件，不碰仓库其他位置。
 *
 * 用法：
 *   npm run clean:out                 # 保留最近 3 次
 *   npm run clean:out -- --keep 5     # 保留最近 5 次
 *   npm run clean:out -- --dry-run    # 只报告，不删
 */
import { existsSync, readdirSync, statSync, unlinkSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STAMP_RE = /(\d{8}-\d{6})/;

function walkFiles(dir, out = []) {
    let entries = [];
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory())
            walkFiles(p, out);
        else if (e.isFile())
            out.push(p);
    }
    return out;
}

/**
 * 纯规划（不删文件）：root 下按时间戳分组，返回要保留 / 要删除的文件清单。
 * keep 为非负整数；keep=0 表示所有带时间戳的产物都清掉。
 */
export function planCleanOut(root, opts = {}) {
    const keep = Math.max(0, Math.floor(Number(opts.keep ?? 3)) || 0);
    const files = walkFiles(root);
    const groups = new Map();
    const untimestamped = [];
    for (const f of files) {
        const m = STAMP_RE.exec(path.basename(f));
        if (!m) {
            untimestamped.push(f);
            continue;
        }
        const stamp = m[1];
        let g = groups.get(stamp);
        if (!g) {
            g = { stamp, files: [], bytes: 0 };
            groups.set(stamp, g);
        }
        let size = 0;
        try {
            size = statSync(f).size;
        }
        catch {
            size = 0;
        }
        g.files.push(f);
        g.bytes += size;
    }
    const ordered = [...groups.values()].sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0));
    const keepGroups = ordered.slice(0, keep);
    const dropGroups = ordered.slice(keep);
    const deleteFiles = dropGroups.flatMap((g) => g.files);
    const deleteBytes = dropGroups.reduce((n, g) => n + g.bytes, 0);
    const keptBytes = keepGroups.reduce((n, g) => n + g.bytes, 0) +
        untimestamped.reduce((n, f) => {
            try {
                return n + statSync(f).size;
            }
            catch {
                return n;
            }
        }, 0);
    return {
        keep,
        stamps: ordered.map((g) => g.stamp),
        keepStamps: keepGroups.map((g) => g.stamp),
        dropStamps: dropGroups.map((g) => g.stamp),
        deleteFiles,
        deleteBytes,
        untimestamped,
        keptFiles: files.length - deleteFiles.length,
        keptBytes,
        totalFiles: files.length,
    };
}

/** 执行清理：删掉 dropFiles，再自底向上移除变空的子目录（root 本身不动）。 */
export function cleanOut(root, opts = {}) {
    const plan = planCleanOut(root, opts);
    const dryRun = opts.dryRun === true;
    if (!dryRun) {
        for (const f of plan.deleteFiles) {
            try {
                unlinkSync(f);
            }
            catch {
                /* 已不在 / 被占用：跳过，下次再清 */
            }
        }
        // 清掉空目录（snapshots 这类子目录里可能全是旧时间戳文件）。
        const prune = (dir) => {
            let entries = [];
            try {
                entries = readdirSync(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const e of entries) {
                if (!e.isDirectory())
                    continue;
                const p = path.join(dir, e.name);
                prune(p);
                try {
                    if (readdirSync(p).length === 0)
                        rmdirSync(p);
                }
                catch {
                    /* 非空 / 无权限：保留 */
                }
            }
        };
        prune(root);
    }
    return plan;
}

function kb(n) {
    return (Number(n || 0) / 1024).toFixed(1) + ' KB';
}

function main(argv) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'out');
    let keep = 3;
    let dryRun = false;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--keep') {
            const n = Number(argv[++i]);
            if (!Number.isInteger(n) || n < 0) {
                console.error('clean:out: --keep 需要非负整数');
                process.exit(2);
            }
            keep = n;
        }
        else if (argv[i] === '--dry-run')
            dryRun = true;
        else {
            console.error('clean:out: 未知参数 ' + argv[i] + '（用法: --keep N / --dry-run）');
            process.exit(2);
        }
    }
    if (!existsSync(root)) {
        console.log('clean:out: tests/out 不存在，无需清理');
        return;
    }
    const plan = cleanOut(root, { keep, dryRun });
    const verb = dryRun ? '将清理' : '已清理';
    console.log(
        'clean:out ' + (dryRun ? '(dry-run) ' : '') + '保留最近 ' + String(keep) + ' 次（' + String(plan.keepStamps.length) + ' 个时间戳）· ' +
        verb + ' ' + String(plan.deleteFiles.length) + ' 个旧文件 / ' + kb(plan.deleteBytes) + ' · ' +
        '保留 ' + String(plan.keptFiles) + ' 个文件 / ' + kb(plan.keptBytes) + '（无时间戳的固定名产物不动）'
    );
    if (dryRun && plan.dropStamps.length)
        console.log('将删除的时间戳: ' + plan.dropStamps.join(', '));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly)
    main(process.argv.slice(2));
