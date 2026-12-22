/**
 * dsh-freecad-plugin —— 交付包完整性校验核心（v2.13.0）。
 *
 * fc_deliver 写 manifest @2 时记录 md5 + sha256；fc_deliver_verify 只读 manifest 与
 * 已落盘文件，验证「文件确实存在且内容没有被替换 / 截断」。不重新体检、不导出、不碰 RPC。
 *
 * verifyManifest 的 io 可注入，unit 测试不需要真实文件；默认 io 用 Node 内置 fs + crypto。
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const DELIVER_MANIFEST_SCHEMAS = Object.freeze([
    'dsh-freecad-plugin/deliver-manifest@1',
    'dsh-freecad-plugin/deliver-manifest@2',
]);

// v3.0.1：分块流式哈希——交付的 STEP/STL 可能数百 MB，整文件 readFileSync 有内存尖峰/OOM 风险。
function hashFile(algorithm, filePath) {
    const hash = createHash(algorithm);
    const fd = openSync(filePath, 'r');
    try {
        const CHUNK = 4 * 1024 * 1024;
        const buf = Buffer.allocUnsafe(CHUNK);
        let bytesRead;
        while ((bytesRead = readSync(fd, buf, 0, CHUNK, null)) > 0)
            hash.update(buf.subarray(0, bytesRead));
    }
    finally {
        closeSync(fd);
    }
    return hash.digest('hex');
}

export function md5File(filePath) {
    return hashFile('md5', filePath);
}

export function sha256File(filePath) {
    return hashFile('sha256', filePath);
}

function defaultIo() {
    return {
        exists: (p) => existsSync(p),
        size: (p) => statSync(p).size,
        md5: md5File,
        sha256: sha256File,
    };
}

function err(index, format, filePath, reason, expected, actual) {
    return {
        index,
        format: format ?? null,
        path: filePath ?? null,
        reason,
        expected: expected === undefined ? null : expected,
        actual: actual === undefined ? null : actual,
    };
}

function isRecord(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 校验 manifest 与文件。
 *
 * @param {object} manifest parsed manifest JSON
 * @param {object} [options]
 * @param {string|null} [options.baseDir] 相对 path 的基准目录（manifest 所在目录）
 * @param {boolean} [options.strict=true] @2 是否要求 sha256 / requested_formats / params / freecad_version
 * @param {object} [options.io] 可注入 { exists, size, md5, sha256 }
 * @returns {{ok:boolean, code:string, schema:string|null, status:string|null, checked:number, errors:object[]}}
 */
export function verifyManifest(manifest, options = {}) {
    const io = { ...defaultIo(), ...(options.io && typeof options.io === 'object' ? options.io : {}) };
    const baseDir = options.baseDir ? String(options.baseDir) : null;
    const strict = options.strict !== false;
    const errors = [];

    if (!isRecord(manifest)) {
        errors.push(err(null, null, null, 'bad_manifest', 'object', typeof manifest));
        return { ok: false, code: 'DELIVER_VERIFY_FAILED', schema: null, status: null, checked: 0, errors };
    }

    const schema = typeof manifest.schema === 'string' ? manifest.schema : null;
    const isV2 = schema === 'dsh-freecad-plugin/deliver-manifest@2';
    if (!DELIVER_MANIFEST_SCHEMAS.includes(schema))
        errors.push(err(null, null, null, 'unsupported_schema', DELIVER_MANIFEST_SCHEMAS.join(' | '), schema));

    if (manifest.status !== 'delivered')
        errors.push(err(null, null, null, 'not_delivered', 'delivered', manifest.status ?? null));

    const exportsList = Array.isArray(manifest.exports) ? manifest.exports : [];
    if (exportsList.length === 0)
        errors.push(err(null, null, null, 'no_exports', 'non-empty exports[]', Array.isArray(manifest.exports) ? 0 : typeof manifest.exports));

    if (strict && isV2) {
        if (!Array.isArray(manifest.requested_formats) || manifest.requested_formats.length === 0)
            errors.push(err(null, null, null, 'missing_requested_formats', 'non-empty string[]', manifest.requested_formats ?? null));
        if (!isRecord(manifest.params)) {
            errors.push(err(null, null, null, 'missing_params', '{linear_deflection, angular_deflection}', manifest.params ?? null));
        }
        else {
            const ld = Number(manifest.params.linear_deflection);
            const ad = Number(manifest.params.angular_deflection);
            if (!Number.isFinite(ld) || ld <= 0 || !Number.isFinite(ad) || ad <= 0)
                errors.push(err(null, null, null, 'invalid_params', 'positive numbers', manifest.params));
        }
        if (!Object.prototype.hasOwnProperty.call(manifest, 'freecad_version'))
            errors.push(err(null, null, null, 'missing_freecad_version', 'string | null', undefined));
        if (Array.isArray(manifest.requested_formats)) {
            const exported = new Set(exportsList.map((ex) => (isRecord(ex) ? ex.format : null)));
            for (const fmt of manifest.requested_formats) {
                if (!exported.has(fmt))
                    errors.push(err(null, fmt, null, 'requested_format_missing', 'export record', null));
            }
        }
    }

    // 逐条校验一个 export / drawing 记录（v2.14.0：drawing[] 与 exports[] 同构，共用这套检查）。
    const checkRecord = (raw, index, kind) => {
        const rec = isRecord(raw) ? raw : {};
        const format = rec.format ?? null;
        const rawPath = typeof rec.path === 'string' && rec.path.trim() ? rec.path : null;
        const filePath = rawPath ? (baseDir ? resolve(baseDir, rawPath) : rawPath) : null;
        if (!rawPath) {
            errors.push(err(index, format, null, 'missing_path', 'path string', rawPath));
            return;
        }

        let exists = false;
        try {
            exists = io.exists(filePath) === true;
        }
        catch (e) {
            errors.push(err(index, format, filePath, 'unreadable', 'readable file', e instanceof Error ? e.message : String(e)));
            return;
        }
        if (!exists) {
            errors.push(err(index, format, filePath, 'missing_file', 'existing file', null));
            return;
        }

        let actualBytes;
        try {
            actualBytes = Number(io.size(filePath));
        }
        catch (e) {
            errors.push(err(index, format, filePath, 'unreadable', 'readable file', e instanceof Error ? e.message : String(e)));
            return;
        }
        const expectedBytes = Number(rec.bytes);
        if (!Number.isFinite(expectedBytes) || expectedBytes !== actualBytes)
            errors.push(err(index, format, filePath, 'bytes_mismatch', rec.bytes ?? null, actualBytes));

        if (typeof rec.md5 !== 'string' || !/^[a-f0-9]{32}$/i.test(rec.md5)) {
            errors.push(err(index, format, filePath, 'md5_mismatch', rec.md5 ?? null, null));
        }
        else {
            let actualMd5 = null;
            try {
                actualMd5 = String(io.md5(filePath)).toLowerCase();
            }
            catch (e) {
                errors.push(err(index, format, filePath, 'unreadable', 'readable file', e instanceof Error ? e.message : String(e)));
            }
            if (actualMd5 !== null && actualMd5 !== rec.md5.toLowerCase())
                errors.push(err(index, format, filePath, 'md5_mismatch', rec.md5.toLowerCase(), actualMd5));
        }

        const requireSha = rec.sha256 !== undefined || (isV2 && strict);
        if (requireSha && (typeof rec.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(rec.sha256))) {
            errors.push(err(index, format, filePath, 'missing_sha256', rec.sha256 ?? null, null));
        }
        else if (typeof rec.sha256 === 'string') {
            let actualSha = null;
            try {
                actualSha = String(io.sha256(filePath)).toLowerCase();
            }
            catch (e) {
                errors.push(err(index, format, filePath, 'unreadable', 'readable file', e instanceof Error ? e.message : String(e)));
            }
            if (actualSha !== null && actualSha !== rec.sha256.toLowerCase())
                errors.push(err(index, format, filePath, 'sha256_mismatch', rec.sha256.toLowerCase(), actualSha));
        }

        // TechDraw 工程图没有稳定回读接口，verify 记 null；只在校验对象明确 ok=false 时报错。
        if (isRecord(rec.verify) && rec.verify.ok === false)
            errors.push(err(index, format, filePath, 'verify_not_ok', 'verify.ok=true', rec.verify));
    };

    const checked = exportsList.length + (Array.isArray(manifest.drawing) ? manifest.drawing.length : 0);
    exportsList.forEach((raw, index) => checkRecord(raw, index, 'export'));
    if (Array.isArray(manifest.drawing))
        manifest.drawing.forEach((raw, index) => checkRecord(raw, index, 'drawing'));

    return {
        ok: errors.length === 0,
        code: errors.length === 0 ? 'DELIVER_VERIFY_PASS' : 'DELIVER_VERIFY_FAILED',
        schema,
        status: manifest.status ?? null,
        checked,
        errors,
    };
}
