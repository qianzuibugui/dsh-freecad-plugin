#!/usr/bin/env node
/**
 * dsh-freecad-plugin —— v3.0.0 发布说明提取（release.yml publish 用，也可本机跑）。
 *
 * 从 CHANGELOG.md 提取 package.json 当前版本对应的 `## [x.y.z]` 段（到下一个 `## [` 为止），
 * 写到 ./release-notes.md。不改写历史、不拼接其他版本；缺段时写占位并 exit 1（提醒收口 CHANGELOG）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function main() {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const version = String(pkg.version || '');
    const text = readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
    const esc = version.replace(/\./g, '\\.');
    const re = new RegExp('##\\s*\\[\\s*' + esc + '\\s*\\][^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s*\\[|\\n---\\s*$|$)');
    const m = re.exec(text);
    if (!m || !m[1] || !m[1].trim()) {
        writeFileSync(path.join(ROOT, 'release-notes.md'), '# v' + version + '\n\n（CHANGELOG.md 缺少 [' + version + '] 段，发布前请先补。）\n');
        process.stderr.write('CHANGELOG 缺 [' + version + '] 段。\n');
        process.exit(1);
    }
    writeFileSync(path.join(ROOT, 'release-notes.md'), '# v' + version + '\n' + m[1].trim() + '\n');
    process.stdout.write('changelog-notes: release-notes.md 已生成（v' + version + '，' + m[1].trim().length + ' 字符）\n');
}

main();