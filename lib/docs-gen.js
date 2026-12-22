/**
 * 文档生成器（v2.11.0「契约收敛」）：从 lib/manifest.js 生成 4 份文档里的工具表。
 *
 *   README.md            → ## 工具一览（N 个 = R 读 + W 写）+ 两张表（诊断/只读、执行/写入）
 *   README.en.md         → ## Tool list (N = R read + W write) + 两张英文表
 *   docs/DETAIL.md       → ## 工具 + 工具 | 说明 | 读/写
 *   tests/BEHAVIOR_MATRIX.md → 工具 | 底层 addon 方法 | e2e 覆盖 | 备注
 *
 * 生成区域用 HTML 注释标记包住：
 *   <!-- docs:gen:<region>:start --> … <!-- docs:gen:<region>:end -->
 * 只改标记之间的内容，标记外的手写文档不动。
 *
 *   npm run docs:gen    写入（无变化则不动文件）
 *   npm run docs:check  只校验；tests/docs.mjs 也调用 checkDocs() 断言「已提交文档 == 重新生成结果」
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TOOL_MANIFEST } from './manifest.js';

/** 表格单元格：转义竖线 / 压掉换行（manifest 里不应有，但防御一下）。 */
function cell(s) {
    return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/** README.md 的中文工具一览（按 mode 分两张表）。 */
export function renderReadmeTools(manifest = TOOL_MANIFEST) {
    const read = manifest.filter((m) => m.mode === 'read');
    const write = manifest.filter((m) => m.mode === 'write');
    return [
        '## 工具一览（' + manifest.length + ' 个 = ' + read.length + ' 读 + ' + write.length + ' 写）',
        '',
        '### 诊断 / 只读（' + read.length + '）',
        '',
        '| 工具 | 说明 |',
        '|---|---|',
        ...read.map((m) => '| `' + m.name + '` | ' + cell(m.summary) + ' |'),
        '',
        '### 执行 / 写入（' + write.length + '）',
        '',
        '| 工具 | 说明 |',
        '|---|---|',
        ...write.map((m) => '| `' + m.name + '` | ' + cell(m.summary) + ' |'),
        '',
    ].join('\n');
}

/** README.en.md 的英文工具一览。 */
export function renderReadmeEnTools(manifest = TOOL_MANIFEST) {
    const read = manifest.filter((m) => m.mode === 'read');
    const write = manifest.filter((m) => m.mode === 'write');
    return [
        '## Tool list (' + manifest.length + ' = ' + read.length + ' read + ' + write.length + ' write)',
        '',
        '### Diagnostics / read-only (' + read.length + ')',
        '',
        '| Tool | Description |',
        '|---|---|',
        ...read.map((m) => '| `' + m.name + '` | ' + cell(m.summaryEn) + ' |'),
        '',
        '### Execution / write (' + write.length + ')',
        '',
        '| Tool | Description |',
        '|---|---|',
        ...write.map((m) => '| `' + m.name + '` | ' + cell(m.summaryEn) + ' |'),
        '',
    ].join('\n');
}

/** docs/DETAIL.md 的工具表。 */
export function renderDetailTools(manifest = TOOL_MANIFEST) {
    return [
        '## 工具',
        '',
        '| 工具 | 说明 | 读/写 |',
        '|---|---|---|',
        ...manifest.map((m) => '| `' + m.name + '` | ' + cell(m.summary) + ' | ' + (m.mode === 'read' ? '读' : '写') + ' |'),
        '',
    ].join('\n');
}

/** tests/BEHAVIOR_MATRIX.md 的「工具 → addon 方法 → 覆盖」表。 */
export function renderMatrixTools(manifest = TOOL_MANIFEST) {
    return [
        '## 工具 → addon 方法 → 覆盖',
        '',
        '| 工具 | 底层 addon 方法 | e2e 覆盖 | 备注 |',
        '|---|---|---|---|',
        ...manifest.map((m) => '| `' + m.name + '` | ' + cell(m.method) + ' | ' + cell(m.e2e) + ' | ' + cell(m.notes) + ' |'),
        '',
    ].join('\n');
}

/** 文档 → 生成区域 + 渲染函数。顺序即 docs:gen 输出顺序。 */
export const DOC_REGIONS = Object.freeze([
    { file: 'README.md', region: 'readme-tools', render: renderReadmeTools },
    { file: 'README.en.md', region: 'readme-en-tools', render: renderReadmeEnTools },
    { file: 'docs/DETAIL.md', region: 'detail-tools', render: renderDetailTools },
    { file: 'tests/BEHAVIOR_MATRIX.md', region: 'matrix-tools', render: renderMatrixTools },
]);

function regionRe(region) {
    return new RegExp('<!-- docs:gen:' + region + ':start -->[\\s\\S]*?<!-- docs:gen:' + region + ':end -->');
}

/** 把标记之间的内容替换成 body（纯函数：不改入参）。标记缺失 / 重复会抛错。 */
export function applyRegion(src, region, body) {
    const re = regionRe(region);
    const hits = src.match(new RegExp(re.source, 'g'));
    if (!hits || hits.length !== 1)
        throw new Error('文档标记缺失或重复：docs:gen:' + region + '（命中 ' + (hits ? hits.length : 0) + ' 次）');
    const block = '<!-- docs:gen:' + region + ':start -->\n' + body.replace(/\s+$/, '') + '\n<!-- docs:gen:' + region + ':end -->';
    return src.replace(re, () => block);
}

/** 生成后的完整文档内容（纯函数）。 */
export function expectedDoc(root, entry) {
    const src = readFileSync(path.join(root, entry.file), 'utf8');
    return applyRegion(src, entry.region, entry.render());
}

/**
 * 生成 / 校验全部文档。
 * @param {string} root 仓库根目录
 * @param {{write?: boolean}} [opts] write=true 时把有变化的文档写回
 * @returns {string[]} 与生成结果不一致（或已更新）的文档相对路径
 */
export function generateDocs(root, opts = {}) {
    const changed = [];
    for (const entry of DOC_REGIONS) {
        const next = expectedDoc(root, entry);
        const cur = readFileSync(path.join(root, entry.file), 'utf8');
        if (next === cur)
            continue;
        changed.push(entry.file);
        if (opts.write === true)
            writeFileSync(path.join(root, entry.file), next);
    }
    return changed;
}

/** 只读校验：返回与 manifest 生成结果不一致的文档列表（空数组 = 无漂移）。 */
export function checkDocs(root) {
    return generateDocs(root, { write: false });
}
