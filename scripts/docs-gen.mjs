#!/usr/bin/env node
/**
 * npm run docs:gen    → 从 lib/manifest.js 重新生成 README / README.en / DETAIL / BEHAVIOR_MATRIX 的工具表
 * npm run docs:check  → 只校验（不写）；有漂移 exit 1
 *
 * 生成逻辑在 lib/docs-gen.js（纯函数）；tests/docs.mjs 直接 import checkDocs() 断言无漂移。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDocs } from '../lib/docs-gen.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

if (check) {
    const drift = generateDocs(root, { write: false });
    if (drift.length) {
        console.error('docs:check FAIL — 以下文档的工具表与 lib/manifest.js 生成结果不一致：');
        for (const f of drift)
            console.error('  · ' + f);
        console.error('运行 npm run docs:gen 重新生成后提交。');
        process.exit(1);
    }
    console.log('docs:check OK（4 份文档的工具表 == manifest 生成结果）');
    process.exit(0);
}

const changed = generateDocs(root, { write: true });
if (changed.length) {
    console.log('docs:gen 已更新 ' + changed.length + ' 份文档：');
    for (const f of changed)
        console.log('  · ' + f);
}
else {
    console.log('docs:gen 无变化（4 份文档的工具表已与 manifest 同步）');
}
