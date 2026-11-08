'use strict';

/**
 * 自研轻量更新器：清单 JSON + Ed25519 验签 + SHA256 校验 + 整包替换 + 备份/回滚 + config 迁移。
 *
 * 清单格式（schema = cx-vws-update/1）：
 * {
 *   "schema": "cx-vws-update/1",
 *   "version": "0.2.0",
 *   "channel": "stable | beta",
 *   "url": "https://example.com/stable/CX-VoiceWorkStation-0.2.0-update.tar.gz",
 *   "sha256": "<整包 sha256>",
 *   "signature": "<base64(Ed25519(canonicalJson(manifest 去掉 signature)))>",
 *   "files": [{ "path": "resources/app/package.json", "sha256": "..." }],
 *   "diff": { "blockmap": null, "from": null, "algorithm": "file-level" },
 *   "notes": "可选",
 *   "releasedAt": "可选"
 * }
 *
 * 更新包为 tar.gz（含待替换的应用目录树）。diff 字段为差分包预留；当前实现仅整包，
 * 若 manifest.diff.algorithm = "file-level"，apply() 会按 files 清单逐文件校验后应用。
 *
 * 生命周期约束：Windows 下运行中的安装目录无法整体替换，apply()/rollback() 必须在应用退出后
 * 由外部更新流程调用（本次交付为库 + 脚本化实测，不接入运行中 GUI）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { applyDelta, DELTA_FORMAT } = require('./blockmap');

const MANIFEST_SCHEMA = 'cx-vws-update/1';
const CHANNELS = ['stable', 'beta'];

class UpdaterError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function stamp(date = new Date()) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 稳定序列化：对象键递归排序，用于签名与验签。 */
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function signManifest(manifest, privateKeyPem) {
  const payload = canonicalJson(payloadOf(manifest));
  return crypto.sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64');
}

function payloadOf(manifest) {
  const copy = { ...manifest };
  delete copy.signature;
  return copy;
}

function verifyManifestSignature(manifest, publicKeyPem) {
  if (!manifest || typeof manifest.signature !== 'string' || !manifest.signature) {
    return { ok: false, reason: '清单缺少 signature' };
  }
  if (!publicKeyPem) {
    return { ok: false, reason: '未配置更新公钥（updater.public_key），拒绝更新' };
  }
  const payload = canonicalJson(payloadOf(manifest));
  try {
    const valid = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      publicKeyPem,
      Buffer.from(manifest.signature, 'base64'),
    );
    return valid ? { ok: true } : { ok: false, reason: 'Ed25519 签名不匹配' };
  } catch (error) {
    return { ok: false, reason: `验签失败：${error.message}` };
  }
}

function parseVersion(raw) {
  const match = String(raw || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new Error(`无法比较版本号：${left} / ${right}`);
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumber = /^\d+$/.test(x);
    const yNumber = /^\d+$/.test(y);
    if (xNumber && yNumber) return Number(x) > Number(y) ? 1 : -1;
    if (xNumber) return -1;
    if (yNumber) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function normalizeArchivePath(raw) {
  const value = String(raw || '').replace(/\\/g, '/');
  if (!value || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new UpdaterError('UNSAFE_ARCHIVE', `更新包包含非法路径：${raw}`);
  }
  const normalized = path.posix.normalize(value);
  if (normalized === '.' || normalized.startsWith('../') || normalized.includes('/../') || normalized === '..') {
    throw new UpdaterError('UNSAFE_ARCHIVE', `更新包包含越界路径：${raw}`);
  }
  return normalized;
}

function readTarString(buffer, offset, length) {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

/** 解压 tar.gz 到 destDir（仅普通文件/目录，拒绝链接与越界路径）。 */
function extractTarGz(archivePath, destDir) {
  const buffer = zlib.gunzipSync(fs.readFileSync(archivePath));
  fs.mkdirSync(destDir, { recursive: true });
  let offset = 0;
  let pendingLongName = null;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(readTarString(header, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = offset + 512;
    const data = buffer.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (type === 'x') continue;
    if (type === '5') continue;
    if (type !== '0' && type !== '\0') {
      throw new UpdaterError('UNSAFE_ARCHIVE', `更新包包含不支持的条目类型：${type}`);
    }

    const rawName = pendingLongName
      || (readTarString(header, 345, 155)
        ? `${readTarString(header, 345, 155)}/${readTarString(header, 0, 100)}`
        : readTarString(header, 0, 100));
    pendingLongName = null;

    const relative = normalizeArchivePath(rawName);
    const target = path.join(destDir, ...relative.split('/'));
    if (!path.resolve(target).startsWith(`${path.resolve(destDir)}${path.sep}`)) {
      throw new UpdaterError('UNSAFE_ARCHIVE', `更新包条目越界：${rawName}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

function copyDirectory(source, target, options = {}) {
  const skip = new Set((options.skip || []).map((item) => item.toLowerCase()));
  fs.cpSync(source, target, {
    recursive: true,
    force: true,
    filter: (src) => {
      const relative = path.relative(source, src);
      if (!relative) return true;
      const top = relative.split(path.sep)[0].toLowerCase();
      return !skip.has(top);
    },
  });
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_error) {
    return null;
  }
}

function deepMerge(base, override) {
  if (!base || typeof base !== 'object' || Array.isArray(base)) return override;
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return override === undefined ? base : override;
  }
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    merged[key] = deepMerge(base[key], value);
  }
  return merged;
}

function assertSafeAppDir(appDir) {
  const resolved = path.resolve(appDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new UpdaterError('APP_DIR_INVALID', `应用目录不存在：${resolved}`);
  }
  if (resolved === path.parse(resolved).root || resolved.length <= 3) {
    throw new UpdaterError('APP_DIR_INVALID', `拒绝在根目录执行更新：${resolved}`);
  }
  return resolved;
}

class Updater {
  constructor(options = {}) {
    if (!options.appDir) throw new Error('Updater 缺少 appDir');
    this.appDir = path.resolve(options.appDir);
    this.appVersion = options.appVersion || '0.0.0';
    this.channel = CHANNELS.includes(options.channel) ? options.channel : 'stable';
    this.feedUrl = String(options.feedUrl || '').replace(/\/+$/, '');
    this.publicKey = options.publicKey || '';
    this.configPath = options.configPath || path.join(this.appDir, 'config.json');
    this.backupRoot = options.backupRoot || path.join(path.dirname(this.appDir), 'cx-vws-backups');
    this.downloadDir = options.downloadDir || path.join(this.backupRoot, '..', 'downloads');
    this.preserve = Array.isArray(options.preserve) ? options.preserve : [];
    this.logger = options.logger || null;
    this.timeoutMs = options.timeoutMs || 30000;
    this.pendingManifest = null;
    this.downloaded = null;
  }

  _log(level, message) {
    if (this.logger) {
      if (level === 'ERROR') this.logger.error(message, 'updater');
      else this.logger.info(message, 'updater');
    }
  }

  _manifestUrls() {
    const urls = [`${this.feedUrl}/${this.channel}/latest.json`];
    if (this.channel === 'beta') urls.push(`${this.feedUrl}/stable/latest.json`);
    return urls;
  }

  async _fetchJson(url) {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { 'cache-control': 'no-cache' },
    });
    if (!response.ok) {
      throw new UpdaterError('FEED_HTTP', `清单请求失败（HTTP ${response.status}）：${url}`);
    }
    try {
      return await response.json();
    } catch (_error) {
      throw new UpdaterError('FEED_INVALID', `清单不是合法 JSON：${url}`);
    }
  }

  /** 校验单个清单：schema/通道/签名/版本。 */
  _validateManifest(manifest, sourceUrl) {
    if (!manifest || manifest.schema !== MANIFEST_SCHEMA) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: `清单 schema 不是 ${MANIFEST_SCHEMA}` };
    }
    if (!parseVersion(manifest.version)) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: `清单版本号非法：${manifest.version}` };
    }
    if (!CHANNELS.includes(manifest.channel)) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: `清单通道非法：${manifest.channel}` };
    }
    if (this.channel === 'stable' && manifest.channel !== 'stable') {
      return { ok: false, code: 'CHANNEL_MISMATCH', reason: `stable 通道拒绝 ${manifest.channel} 清单` };
    }
    const signature = verifyManifestSignature(manifest, this.publicKey);
    if (!signature.ok) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: signature.reason };
    }
    if (typeof manifest.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(manifest.sha256)) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 sha256 非法' };
    }
    if (typeof manifest.url !== 'string' || !manifest.url) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单缺少 url' };
    }
    if (manifest.diff !== undefined && manifest.diff !== null) {
      if (typeof manifest.diff !== 'object' || Array.isArray(manifest.diff)) {
        return { ok: false, code: 'MANIFEST_INVALID', reason: 'manifest.diff 必须是对象' };
      }
      const algorithm = manifest.diff.algorithm;
      if (algorithm !== 'file-level' && algorithm !== 'blockmap') {
        return { ok: false, code: 'MANIFEST_INVALID', reason: `未知 diff.algorithm：${algorithm}` };
      }
      if (algorithm === 'blockmap') {
        for (const key of ['descriptor', 'patch', 'descriptor_sha256', 'patch_sha256']) {
          if (typeof manifest.diff[key] !== 'string' || !manifest.diff[key]) {
            return { ok: false, code: 'MANIFEST_INVALID', reason: `diff.blockmap 缺少 ${key}` };
          }
        }
        for (const key of ['descriptor_sha256', 'patch_sha256']) {
          if (!/^[0-9a-f]{64}$/i.test(manifest.diff[key])) {
            return { ok: false, code: 'MANIFEST_INVALID', reason: `diff.${key} 非法` };
          }
        }
      }
    }
    let resolvedUrl;
    try {
      resolvedUrl = new URL(manifest.url, sourceUrl).toString();
    } catch (_error) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: `清单 url 非法：${manifest.url}` };
    }
    return { ok: true, manifest: { ...manifest, url: resolvedUrl } };
  }

  /**
   * 检查更新。签名不符/通道不符分别返回 SIGNATURE_INVALID / CHANNEL_MISMATCH，不会静默当作“无更新”。
   * @returns {Promise<{ok: boolean, available: boolean, version?: string, manifest?: object,
   *                    channel?: string, code?: string, reason?: string}>}
   */
  async check() {
    if (!this.feedUrl) {
      return { ok: false, available: false, code: 'FEED_MISSING', reason: '未配置更新源（updater.feed_url）' };
    }
    const problems = [];
    let best = null;
    for (const url of this._manifestUrls()) {
      let manifest;
      try {
        manifest = await this._fetchJson(url);
      } catch (error) {
        problems.push(`${url}：${error.message}`);
        continue;
      }
      const validation = this._validateManifest(manifest, url);
      if (!validation.ok) {
        problems.push(`${url}：${validation.reason}`);
        if (validation.code === 'SIGNATURE_INVALID') {
          return { ok: false, available: false, code: validation.code, reason: validation.reason };
        }
        continue;
      }
      const candidate = validation.manifest;
      if (compareVersions(candidate.version, this.appVersion) <= 0) {
        problems.push(`${url}：版本 ${candidate.version} 不高于当前 ${this.appVersion}`);
        continue;
      }
      if (!best || compareVersions(candidate.version, best.version) > 0) best = candidate;
    }

    if (!best) {
      return {
        ok: true,
        available: false,
        code: 'UP_TO_DATE',
        reason: problems.length ? problems.join('；') : '已是最新版本',
      };
    }
    this.pendingManifest = best;
    this._log('INFO', `发现新版本 ${best.version}（${best.channel}）`);
    return {
      ok: true,
      available: true,
      version: best.version,
      channel: best.channel,
      manifest: best,
      notes: best.notes || '',
    };
  }

  /** 下载并校验 pendingManifest 指向的整包或块级差分包。 */
  async download() {
    const manifest = this.pendingManifest;
    if (!manifest) {
      return { ok: false, code: 'NO_MANIFEST', reason: '请先调用 check() 获取清单' };
    }
    fs.mkdirSync(this.downloadDir, { recursive: true });
    const diff = manifest.diff || {};
    if (diff.algorithm === 'blockmap') {
      return this._downloadDelta(manifest, diff);
    }
    const fileName = path.basename(new URL(manifest.url).pathname) || `update-${manifest.version}.tar.gz`;
    const target = path.join(this.downloadDir, `${manifest.version}-${fileName}`);
    const progress = { bytes: 0 };
    const hash = crypto.createHash('sha256');

    try {
      const response = await fetch(manifest.url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
      if (!response.ok || !response.body) {
        return { ok: false, code: 'DOWNLOAD_HTTP', reason: `下载失败（HTTP ${response.status}）` };
      }
      await pipeline(
        Readable.fromWeb(response.body),
        new Transform({
          transform(chunk, _encoding, callback) {
            hash.update(chunk);
            progress.bytes += chunk.length;
            callback(null, chunk);
          },
        }),
        fs.createWriteStream(target),
      );
    } catch (error) {
      fs.rmSync(target, { force: true });
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: `下载失败：${error.message}` };
    }

    const actual = hash.digest('hex');
    if (actual !== String(manifest.sha256).toLowerCase()) {
      fs.rmSync(target, { force: true });
      return {
        ok: false,
        code: 'SHA256_MISMATCH',
        reason: `整包 sha256 校验失败（期望 ${manifest.sha256}，实际 ${actual}）`,
      };
    }
    this.downloaded = { path: target, manifest, sha256: actual, bytes: progress.bytes };
    this._log('INFO', `更新包下载完成 ${target}（${progress.bytes} 字节）`);
    return { ok: true, path: target, sha256: actual, bytes: progress.bytes, version: manifest.version };
  }

  /** 流式下载到 target 并顺带计算 SHA256（失败清理半成品）。 */
  async _downloadTo(url, target) {
    const progress = { bytes: 0 };
    const hash = crypto.createHash('sha256');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
      if (!response.ok || !response.body) {
        return { ok: false, code: 'DOWNLOAD_HTTP', reason: `下载失败（HTTP ${response.status}）：${url}` };
      }
      await pipeline(
        Readable.fromWeb(response.body),
        new Transform({
          transform(chunk, _encoding, callback) {
            hash.update(chunk);
            progress.bytes += chunk.length;
            callback(null, chunk);
          },
        }),
        fs.createWriteStream(target),
      );
    } catch (error) {
      fs.rmSync(target, { force: true });
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: `下载失败：${error.message}` };
    }
    return { ok: true, sha256: hash.digest('hex'), bytes: progress.bytes };
  }

  /** 下载 blockmap 差分（descriptor + patch），不下载整包。 */
  async _downloadDelta(manifest, diff) {
    const baseUrl = manifest.url;
    const descriptorUrl = new URL(diff.descriptor, baseUrl).toString();
    const patchUrl = new URL(diff.patch, baseUrl).toString();
    const descriptorName = path.basename(new URL(descriptorUrl).pathname) || 'update.delta.json';
    const patchName = path.basename(new URL(patchUrl).pathname) || 'update.patch';
    const descriptorPath = path.join(this.downloadDir, `${manifest.version}-${descriptorName}`);
    const patchPath = path.join(this.downloadDir, `${manifest.version}-${patchName}`);

    const descriptor = await this._downloadTo(descriptorUrl, descriptorPath);
    if (!descriptor.ok) return descriptor;
    if (descriptor.sha256 !== String(diff.descriptor_sha256).toLowerCase()) {
      fs.rmSync(descriptorPath, { force: true });
      return { ok: false, code: 'DESCRIPTOR_HASH_MISMATCH', reason: '差分描述文件 sha256 校验失败' };
    }

    const patch = await this._downloadTo(patchUrl, patchPath);
    if (!patch.ok) {
      fs.rmSync(descriptorPath, { force: true });
      return patch;
    }
    if (patch.sha256 !== String(diff.patch_sha256).toLowerCase()) {
      fs.rmSync(descriptorPath, { force: true });
      fs.rmSync(patchPath, { force: true });
      return { ok: false, code: 'PATCH_HASH_MISMATCH', reason: '差分 patch sha256 校验失败' };
    }

    this.downloaded = {
      mode: 'delta',
      manifest,
      descriptorPath,
      patchPath,
      descriptorSha256: descriptor.sha256,
      patchSha256: patch.sha256,
      bytes: descriptor.bytes + patch.bytes,
    };
    this._log(
      'INFO',
      `差分包下载完成 ${descriptorPath} + ${patchPath}（${this.downloaded.bytes} 字节）`,
    );
    return {
      ok: true,
      mode: 'delta',
      descriptorPath,
      patchPath,
      descriptorSha256: descriptor.sha256,
      patchSha256: patch.sha256,
      bytes: this.downloaded.bytes,
      version: manifest.version,
    };
  }

  /**
   * 应用整包更新：备份 → 替换 → 迁移 config → 失败自动回滚。
   * apply()/rollback() 必须在应用退出后调用（Windows 目录锁）。
   * @param {string} packagePath
   * @param {object} manifest
   * @param {{failAfterBackup?: boolean, expectedFiles?: Array}} [options] failAfterBackup 仅供回滚实测
   */
  async apply(packagePath, manifest, options = {}) {
    const appDir = assertSafeAppDir(this.appDir);
    if (!packagePath || !fs.existsSync(packagePath)) {
      return { ok: false, code: 'PACKAGE_MISSING', reason: `更新包不存在：${packagePath}` };
    }
    const validation = this._validateApplyManifest(manifest);
    if (!validation.ok) return validation;
    if (manifest.sha256) {
      const actual = await sha256File(packagePath);
      if (actual !== String(manifest.sha256).toLowerCase()) {
        return {
          ok: false,
          code: 'SHA256_MISMATCH',
          reason: `更新包 sha256 校验失败（期望 ${manifest.sha256}，实际 ${actual}）`,
        };
      }
    }

    const workingRoot = path.join(
      this.backupRoot,
      '..',
      `staging-${stamp()}-${process.pid}-${crypto.randomBytes(2).toString('hex')}`,
    );
    const staging = path.join(workingRoot, 'payload');
    this._log('INFO', `开始应用更新 ${this.appVersion} → ${manifest.version}（${appDir}）`);

    try {
      fs.rmSync(workingRoot, { recursive: true, force: true });
      extractTarGz(packagePath, staging);
      const problem = await this._verifyManifestFiles(staging, manifest);
      if (problem) return problem;
      return await this._applyStaging(staging, manifest, options, workingRoot);
    } catch (error) {
      return {
        ok: false,
        code: error.code || 'APPLY_FAILED',
        reason: error.message,
        rolledBack: false,
      };
    } finally {
      fs.rmSync(workingRoot, { recursive: true, force: true });
    }
  }

  /** 应用 blockmap 差分：用旧安装目录重建目标文件，再走与整包相同的替换/回滚。 */
  async applyDelta(descriptorPath, patchPath, manifest, options = {}) {
    const appDir = assertSafeAppDir(this.appDir);
    if (!descriptorPath || !fs.existsSync(descriptorPath)) {
      return { ok: false, code: 'DESCRIPTOR_MISSING', reason: `差分描述不存在：${descriptorPath}` };
    }
    if (!patchPath || !fs.existsSync(patchPath)) {
      return { ok: false, code: 'PATCH_MISSING', reason: `差分 patch 不存在：${patchPath}` };
    }
    const validation = this._validateApplyManifest(manifest);
    if (!validation.ok) return validation;

    const diff = manifest.diff || {};
    if (diff.algorithm !== 'blockmap') {
      return { ok: false, code: 'DELTA_INVALID', reason: '清单 diff.algorithm 不是 blockmap' };
    }
    if (diff.descriptor_sha256) {
      const actual = await sha256File(descriptorPath);
      if (actual !== String(diff.descriptor_sha256).toLowerCase()) {
        return { ok: false, code: 'DESCRIPTOR_HASH_MISMATCH', reason: '差分描述 sha256 校验失败' };
      }
    }
    if (diff.patch_sha256) {
      const actual = await sha256File(patchPath);
      if (actual !== String(diff.patch_sha256).toLowerCase()) {
        return { ok: false, code: 'PATCH_HASH_MISMATCH', reason: '差分 patch sha256 校验失败' };
      }
    }

    let descriptor;
    try {
      descriptor = JSON.parse(fs.readFileSync(descriptorPath, 'utf8'));
    } catch (error) {
      return { ok: false, code: 'DELTA_INVALID', reason: `差分描述不是合法 JSON：${error.message}` };
    }
    if (!descriptor || descriptor.format !== DELTA_FORMAT) {
      return { ok: false, code: 'DELTA_INVALID', reason: `差分描述格式不是 ${DELTA_FORMAT}` };
    }
    if (descriptor.from && manifest.diff.from && descriptor.from !== manifest.diff.from) {
      return {
        ok: false,
        code: 'DELTA_SOURCE_MISMATCH',
        reason: `差分源版本不符（descriptor=${descriptor.from}，manifest=${manifest.diff.from}）`,
      };
    }

    const workingRoot = path.join(
      this.backupRoot,
      '..',
      `staging-${stamp()}-${process.pid}-${crypto.randomBytes(2).toString('hex')}`,
    );
    const staging = path.join(workingRoot, 'payload');
    this._log('INFO', `开始应用差分包 ${this.appVersion} → ${manifest.version}（${appDir}）`);

    try {
      fs.rmSync(workingRoot, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      // 以当前安装目录为基底，未变化文件自然保留；preserve 目录由替换阶段从旧目录回填。
      copyDirectory(appDir, staging, { skip: this.preserve });
      const stats = applyDelta(appDir, staging, descriptor, patchPath);
      const problem = await this._verifyManifestFiles(staging, manifest);
      if (problem) return problem;
      const result = await this._applyStaging(staging, manifest, options, workingRoot);
      return { ...result, delta: stats };
    } catch (error) {
      return {
        ok: false,
        code: error.code || 'DELTA_APPLY_FAILED',
        reason: error.message,
        rolledBack: false,
      };
    } finally {
      fs.rmSync(workingRoot, { recursive: true, force: true });
    }
  }

  /** 校验 apply/applyDelta 共用前置条件（版本 + 签名）。 */
  _validateApplyManifest(manifest) {
    const version = manifest && manifest.version;
    if (!version || !parseVersion(version)) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单版本号非法' };
    }
    if (this.publicKey) {
      const signature = verifyManifestSignature(manifest, this.publicKey);
      if (!signature.ok) {
        return { ok: false, code: 'SIGNATURE_INVALID', reason: signature.reason };
      }
    }
    return { ok: true };
  }

  /** 逐文件校验 manifest.files；返回 null 表示通过。 */
  async _verifyManifestFiles(root, manifest) {
    const fileList = Array.isArray(manifest.files) ? manifest.files : [];
    for (const entry of fileList) {
      const relative = normalizeArchivePath(entry.path);
      const target = path.join(root, ...relative.split('/'));
      if (!fs.existsSync(target)) {
        return { ok: false, code: 'FILE_MISSING', reason: `更新包缺少清单文件：${entry.path}` };
      }
      // eslint-disable-next-line no-await-in-loop
      const actual = await sha256File(target);
      if (actual !== String(entry.sha256 || '').toLowerCase()) {
        return { ok: false, code: 'FILE_HASH_MISMATCH', reason: `文件哈希不符：${entry.path}` };
      }
    }
    return null;
  }

  /** 备份 → 替换 → 迁移 config → 失败自动回滚（整包与差分共用）。 */
  async _applyStaging(staging, manifest, options, workingRoot) {
    const appDir = assertSafeAppDir(this.appDir);
    const version = manifest.version;
    const backupDir = path.join(
      this.backupRoot,
      `${this.appVersion}-${stamp()}-${crypto.randomBytes(2).toString('hex')}`,
    );
    const configAfter = this.configPath;
    const userConfig = readJson(this.configPath);
    const previousVersion = this.appVersion;
    const preservedRoot = path.join(workingRoot, 'preserved');
    const fileList = Array.isArray(manifest.files) ? manifest.files : [];

    try {
      // 先把需要保留的数据目录快照到暂存区，任何失败路径都能恢复用户数据。
      for (const entry of this.preserve) {
        const from = path.join(appDir, entry);
        if (fs.existsSync(from)) {
          fs.mkdirSync(preservedRoot, { recursive: true });
          fs.cpSync(from, path.join(preservedRoot, entry), { recursive: true, force: true });
        }
      }

      fs.mkdirSync(this.backupRoot, { recursive: true });
      copyDirectory(appDir, backupDir, { skip: this.preserve });
      this._log('INFO', `已备份当前版本到 ${backupDir}`);

      if (options.failAfterBackup) {
        throw new UpdaterError('INJECTED_FAILURE', '测试注入：备份后失败');
      }

      const oldDir = `${appDir}.update-old-${process.pid}`;
      fs.rmSync(oldDir, { recursive: true, force: true });
      fs.renameSync(appDir, oldDir);
      try {
        fs.mkdirSync(appDir, { recursive: true });
        for (const entry of fs.readdirSync(staging)) {
          fs.cpSync(path.join(staging, entry), path.join(appDir, entry), { recursive: true, force: true });
        }
        for (const entry of this.preserve) {
          const from = path.join(oldDir, entry);
          if (fs.existsSync(from)) {
            fs.cpSync(from, path.join(appDir, entry), { recursive: true, force: true });
          }
        }
      } catch (error) {
        fs.rmSync(appDir, { recursive: true, force: true });
        fs.renameSync(oldDir, appDir);
        throw error;
      }
      fs.rmSync(oldDir, { recursive: true, force: true });

      let configMigrated = false;
      if (userConfig) {
        const defaults = readJson(path.join(appDir, 'config.default.json'))
          || readJson(path.join(appDir, 'resources', 'config.default.json'))
          || {};
        const merged = deepMerge(defaults, userConfig);
        fs.mkdirSync(path.dirname(configAfter), { recursive: true });
        fs.writeFileSync(configAfter, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
        configMigrated = true;
      }

      fs.mkdirSync(this.backupRoot, { recursive: true });
      fs.writeFileSync(
        path.join(this.backupRoot, 'last.json'),
        `${JSON.stringify({
          backupDir,
          fromVersion: previousVersion,
          toVersion: version,
          appliedAt: new Date().toISOString(),
        }, null, 2)}\n`,
        'utf8',
      );

      this.appVersion = version;
      this.downloaded = null;
      this.pendingManifest = null;
      this._log('INFO', `更新完成：${version}；备份 ${backupDir}`);
      return {
        ok: true,
        version,
        previousVersion,
        backupDir,
        configMigrated,
        ...(fileList.length ? { verifiedFiles: fileList.length } : {}),
      };
    } catch (error) {
      const restored = this._restoreAfterFailure(backupDir, appDir, preservedRoot);
      this._log('ERROR', `更新失败并回滚：${error.message}`);
      return {
        ok: false,
        code: error.code || 'APPLY_FAILED',
        reason: error.message,
        rolledBack: restored,
        backupDir: fs.existsSync(backupDir) ? backupDir : null,
      };
    }
  }

  _restoreAfterFailure(backupDir, appDir, preservedRoot) {
    if (!fs.existsSync(backupDir)) return false;
    try {
      copyDirectory(backupDir, appDir);
      if (preservedRoot && fs.existsSync(preservedRoot)) {
        for (const entry of fs.readdirSync(preservedRoot)) {
          fs.rmSync(path.join(appDir, entry), { recursive: true, force: true });
          fs.cpSync(path.join(preservedRoot, entry), path.join(appDir, entry), {
            recursive: true,
            force: true,
          });
        }
      }
      return true;
    } catch (_error) {
      return false;
    }
  }

  async applyDownloaded(options = {}) {
    const downloaded = this.downloaded;
    if (!downloaded) {
      return { ok: false, code: 'NO_PACKAGE', reason: '请先调用 download() 下载更新包' };
    }
    if (downloaded.mode === 'delta') {
      return this.applyDelta(
        downloaded.descriptorPath,
        downloaded.patchPath,
        downloaded.manifest,
        options,
      );
    }
    return this.apply(downloaded.path, downloaded.manifest, options);
  }

  /**
   * 回滚到指定备份（缺省读取 <backupRoot>/last.json）。
   * 当前数据目录（preserve 列表）会从失败版本复制回恢复后的目录。
   */
  async rollback(backupDir) {
    const appDir = assertSafeAppDir(this.appDir);
    let target = backupDir;
    const last = readJson(path.join(this.backupRoot, 'last.json'));
    if (!target) {
      target = last && last.backupDir;
    }
    if (!target || !fs.existsSync(target)) {
      return { ok: false, code: 'BACKUP_MISSING', reason: `备份目录不存在：${target}` };
    }
    const failedDir = `${appDir}.rollback-${stamp()}-${process.pid}-${crypto.randomBytes(2).toString('hex')}`;
    try {
      fs.renameSync(appDir, failedDir);
      copyDirectory(target, appDir);
      for (const entry of this.preserve) {
        const from = path.join(failedDir, entry);
        if (fs.existsSync(from)) {
          fs.rmSync(path.join(appDir, entry), { recursive: true, force: true });
          fs.cpSync(from, path.join(appDir, entry), { recursive: true, force: true });
        }
      }
      fs.rmSync(failedDir, { recursive: true, force: true });
      if (last && last.fromVersion) this.appVersion = last.fromVersion;
      this._log('INFO', `已回滚到备份 ${target}`);
      return { ok: true, restoredFrom: target, appDir };
    } catch (error) {
      if (fs.existsSync(failedDir) && !fs.existsSync(appDir)) {
        try {
          fs.renameSync(failedDir, appDir);
        } catch (_error) {
          // 保留 failedDir 供人工恢复
        }
      }
      return { ok: false, code: 'ROLLBACK_FAILED', reason: error.message };
    }
  }
}

module.exports = {
  Updater,
  UpdaterError,
  MANIFEST_SCHEMA,
  CHANNELS,
  canonicalJson,
  signManifest,
  verifyManifestSignature,
  compareVersions,
  parseVersion,
  sha256File,
  extractTarGz,
  normalizeArchivePath,
};
