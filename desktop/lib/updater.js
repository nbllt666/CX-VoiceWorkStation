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
const { Readable, Transform, Writable } = require('stream');
const { pipeline } = require('stream/promises');
const { applyDelta, DELTA_FORMAT } = require('./blockmap');

const MANIFEST_SCHEMA = 'cx-vws-update/1';
const CHANNELS = ['stable', 'beta'];
/** 解压总量硬上限默认值（3 GiB），可由 apply(..., { maxExtractBytes }) 覆盖。 */
const DEFAULT_MAX_EXTRACT_BYTES = 3 * 1024 * 1024 * 1024;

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

function archiveTooLargeError(limit) {
  return new UpdaterError('ARCHIVE_TOO_LARGE', `更新包解压总量超过上限（${limit} 字节）`);
}

function writeStreamChunk(stream, slice) {
  return new Promise((resolve, reject) => {
    stream.write(slice, (error) => (error ? reject(error) : resolve()));
  });
}

/**
 * 流式解压 tar.gz 到 destDir（仅普通文件/目录，拒绝链接、拒绝越界路径）。
 * 内存占用上限为「单个 tar 条目 + 流缓冲」，不再一次性载入整包；
 * 解压总量超过 maxExtractBytes（默认 3 GiB）抛 UpdaterError('ARCHIVE_TOO_LARGE')。
 * @param {string} archivePath
 * @param {string} destDir
 * @param {{maxExtractBytes?: number}} [options]
 * @returns {Promise<void>}
 */
async function extractTarGz(archivePath, destDir, options = {}) {
  const maxExtractBytes = Number(options.maxExtractBytes) > 0
    ? Math.floor(Number(options.maxExtractBytes))
    : DEFAULT_MAX_EXTRACT_BYTES;
  fs.mkdirSync(destDir, { recursive: true });
  const resolvedDest = path.resolve(destDir);

  let pending = Buffer.alloc(0);
  let pendingLongName = null;
  let entry = null;
  let totalBytes = 0;
  let stopped = false;

  const finalizeEntry = async (current) => {
    if (current.kind === 'file') {
      await new Promise((resolve, reject) => {
        current.stream.once('error', reject);
        current.stream.end(() => resolve());
      });
    } else if (current.kind === 'name') {
      pendingLongName = Buffer.concat(current.chunks).toString('utf8').replace(/\0+$/, '');
    }
  };

  const consume = async (chunk) => {
    if (stopped) return;
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (!stopped) {
      if (entry) {
        if (entry.bodyRemaining > 0) {
          if (!pending.length) return;
          const take = Math.min(entry.bodyRemaining, pending.length);
          const slice = pending.subarray(0, take);
          pending = pending.subarray(take);
          entry.bodyRemaining -= take;
          totalBytes += take;
          if (totalBytes > maxExtractBytes) throw archiveTooLargeError(maxExtractBytes);
          if (entry.kind === 'file') await writeStreamChunk(entry.stream, slice);
          else if (entry.kind === 'name') entry.chunks.push(Buffer.from(slice));
          if (entry.error) throw entry.error;
          if (entry.bodyRemaining > 0) return;
        }
        if (entry.padRemaining > 0) {
          if (!pending.length) return;
          const take = Math.min(entry.padRemaining, pending.length);
          pending = pending.subarray(take);
          entry.padRemaining -= take;
          totalBytes += take;
          if (totalBytes > maxExtractBytes) throw archiveTooLargeError(maxExtractBytes);
          if (entry.padRemaining > 0) return;
        }
        // eslint-disable-next-line no-await-in-loop
        await finalizeEntry(entry);
        entry = null;
        continue;
      }

      if (pending.length < 512) return;
      const header = pending.subarray(0, 512);
      pending = pending.subarray(512);
      if (header.every((byte) => byte === 0)) {
        // tar 结束块（后续填充全 0），保持原实现语义：忽略剩余数据。
        stopped = true;
        return;
      }
      const size = parseInt(readTarString(header, 124, 12).trim() || '0', 8);
      const type = String.fromCharCode(header[156] || 48);
      if (!Number.isFinite(size) || size < 0 || !Number.isInteger(size)) {
        throw new UpdaterError('UNSAFE_ARCHIVE', `更新包条目长度非法：${size}`);
      }
      const padded = Math.ceil(size / 512) * 512;
      const base = { bodyRemaining: size, padRemaining: padded - size };

      if (type === 'L') {
        entry = { ...base, kind: 'name', chunks: [] };
        continue;
      }
      if (type === 'x') {
        entry = { ...base, kind: 'skip' };
        continue;
      }
      if (type === '5') {
        entry = { ...base, kind: 'skip' };
        continue;
      }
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
      if (!path.resolve(target).startsWith(`${resolvedDest}${path.sep}`)) {
        throw new UpdaterError('UNSAFE_ARCHIVE', `更新包条目越界：${rawName}`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const stream = fs.createWriteStream(target);
      const fileEntry = { ...base, kind: 'file', stream, error: null };
      stream.on('error', (error) => {
        fileEntry.error = error;
      });
      entry = fileEntry;
    }
  };

  try {
    const consumer = new Writable({
      write(chunk, _encoding, callback) {
        consume(chunk).then(() => callback(), (error) => callback(error));
      },
    });
    await pipeline(
      fs.createReadStream(archivePath),
      zlib.createGunzip({ maxOutputLength: maxExtractBytes }),
      consumer,
    );
    if (entry && (entry.bodyRemaining > 0 || entry.padRemaining > 0 || entry.kind === 'file')) {
      throw new UpdaterError('UNSAFE_ARCHIVE', '更新包在条目中途截断');
    }
  } catch (error) {
    if (entry && entry.stream) {
      try {
        entry.stream.destroy();
      } catch (_destroyError) {
        // 忽略销毁异常，保留原始错误
      }
    }
    if (error && error.code === 'ERR_BUFFER_TOO_LARGE') {
      throw archiveTooLargeError(maxExtractBytes);
    }
    throw error;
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

const UPDATE_OLD_SUFFIX = '.update-old-';
const UPDATE_NEW_SUFFIX = '.update-new-';

function safeMtimeMs(target) {
  try {
    return fs.statSync(target).mtimeMs;
  } catch (_error) {
    return 0;
  }
}

/**
 * 启动时自愈：修复被断电/强杀中断的更新替换（apply 的原子换目录残留）。
 *
 * 判定顺序：
 * 1. appDir/package.json 缺失且存在 `${appDir}.update-old-*` → 把 mtime 最新的旧目录 rename 回 appDir，
 *    返回 {recovered:true, action:'restored-old', dir}；
 * 2. appDir 完好但残留 `.update-old-*` / `.update-new-*` → 全部删除，返回 {recovered:false, action:'cleaned', dirs}；
 * 3. 无需动作 → {recovered:false, action:'noop'}；
 * 4. 任何异常都不抛出，返回 {recovered:false, action:'error', reason} 并调用 logger.error（若提供）。
 *
 * @param {string} appDir 安装目录
 * @param {{logger?: {error: Function, info?: Function}}} [options]
 * @returns {{recovered: boolean, action: 'restored-old'|'cleaned'|'noop'|'error',
 *            dir?: string, dirs?: string[], reason?: string}}
 */
function recoverInterruptedApply(appDir, options = {}) {
  const logger = options && options.logger ? options.logger : null;
  const logError = (message) => {
    try {
      if (logger && typeof logger.error === 'function') logger.error(message, 'updater');
    } catch (_logError) {
      // 日志失败不得影响自愈结论
    }
  };
  const logInfo = (message) => {
    try {
      if (logger && typeof logger.info === 'function') logger.info(message, 'updater');
    } catch (_logError) {
      // 同上
    }
  };

  try {
    if (!appDir || typeof appDir !== 'string') throw new Error('缺少 appDir');
    const resolved = path.resolve(appDir);
    const parent = path.dirname(resolved);
    const base = path.basename(resolved);
    if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
      return { recovered: false, action: 'noop' };
    }

    const oldPrefix = `${base}${UPDATE_OLD_SUFFIX}`;
    const newPrefix = `${base}${UPDATE_NEW_SUFFIX}`;
    const leftover = fs.readdirSync(parent, { withFileTypes: true })
      .filter((item) => item.isDirectory())
      .map((item) => item.name)
      .filter((name) => name.startsWith(oldPrefix) || name.startsWith(newPrefix))
      .map((name) => ({
        full: path.join(parent, name),
        kind: name.startsWith(oldPrefix) ? 'old' : 'new',
      }));
    const oldDirs = leftover.filter((item) => item.kind === 'old');
    const newDirs = leftover.filter((item) => item.kind === 'new');

    const appDirExists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    const intact = appDirExists && fs.existsSync(path.join(resolved, 'package.json'));

    if (!intact) {
      if (oldDirs.length === 0) {
        // 没有可恢复的旧目录：只清理残留新目录，安装态缺失由上层报错
        for (const dir of newDirs) {
          try {
            fs.rmSync(dir.full, { recursive: true, force: true });
          } catch (_cleanError) {
            // 忽略单目录清理失败
          }
        }
        return { recovered: false, action: 'noop' };
      }
      const sorted = oldDirs
        .slice()
        .sort((a, b) => safeMtimeMs(b.full) - safeMtimeMs(a.full));
      const target = sorted[0].full;
      if (appDirExists) fs.rmSync(resolved, { recursive: true, force: true });
      fs.renameSync(target, resolved);
      for (const dir of [...sorted.slice(1), ...newDirs]) {
        try {
          fs.rmSync(dir.full, { recursive: true, force: true });
        } catch (_cleanError) {
          // 忽略单目录清理失败
        }
      }
      logInfo(`已从 ${target} 恢复被中断更新的安装目录`);
      return { recovered: true, action: 'restored-old', dir: target };
    }

    if (leftover.length === 0) return { recovered: false, action: 'noop' };

    const dirs = [];
    for (const dir of leftover) {
      fs.rmSync(dir.full, { recursive: true, force: true });
      dirs.push(dir.full);
    }
    logInfo(`已清理 ${dirs.length} 个更新残留目录`);
    return { recovered: false, action: 'cleaned', dirs };
  } catch (error) {
    logError(`更新中断自愈失败：${error.message}`);
    return { recovered: false, action: 'error', reason: error.message };
  }
}

// ---------------------------------------------------------------------------
// 主进程接线辅助（N-10 配置路径 / A 公钥注入 / #50 自愈摘要）
// 纯函数：不读写全局状态，可由 node 测试直接调用。
// ---------------------------------------------------------------------------

/** 单行注入的 PEM（`\n` 被折叠成字面量）还原成多行 PEM；base64 不含反斜杠，转换安全。 */
function normalizePem(text) {
  const value = String(text).trim();
  if (value.includes('\\n') && !value.includes('\n')) return value.replace(/\\n/g, '\n');
  return value;
}

/**
 * 解析更新器读写用户配置的路径（N-10）：安装目录（Program Files 下）通常不可写，
 * 因此优先使用可写的用户配置。
 *
 * 优先级：`userConfigPath`（后端用户配置，与 `CXO_VWS_USER_CONFIG` 同源）
 *        → `<userDataPath>/config.json`（`app.getPath('userData')`）
 *        → `fallbackPath`（旧行为，来源标记为 `fallback`，调用方须打印 warn）。
 *
 * @param {{userConfigPath?: string, userDataPath?: string, fallbackPath?: string}} [options]
 * @returns {{path: string, source: 'user-config'|'user-data'|'fallback'}}
 */
function resolveUpdaterConfigPath(options = {}) {
  const userConfigPath = typeof options.userConfigPath === 'string'
    ? options.userConfigPath.trim()
    : '';
  if (userConfigPath) return { path: path.resolve(userConfigPath), source: 'user-config' };
  const userDataPath = typeof options.userDataPath === 'string' ? options.userDataPath.trim() : '';
  if (userDataPath) return { path: path.join(userDataPath, 'config.json'), source: 'user-data' };
  const fallbackPath = typeof options.fallbackPath === 'string' ? options.fallbackPath.trim() : '';
  const fallback = fallbackPath || path.join(process.cwd(), 'config.json');
  return { path: path.resolve(fallback), source: 'fallback' };
}

/**
 * 解析更新签名公钥（A）：注入顺序为
 * 1. `envValue`（构建时注入的纯 PEM 文本，`CXO_VWS_UPDATER_PUBKEY`）；
 * 2. `keyFile`（打包态 `resources/update-pubkey.pem`，存在才读；为空/读失败只 warn）；
 * 3. `configValue`（`config.updater.public_key`）；
 * 4. 都没有 → 空串（**不注入占位/假公钥**，否则验签永远失败且难以察觉）。
 *
 * @param {{envValue?: string, keyFile?: string, configValue?: string,
 *          warn?: (message: string) => void}} [options]
 * @returns {{publicKey: string, source: 'env'|'file'|'config'|'none'}}
 */
function resolveUpdaterPublicKey(options = {}) {
  const warn = typeof options.warn === 'function' ? options.warn : () => {};
  const envValue = typeof options.envValue === 'string' ? options.envValue.trim() : '';
  if (envValue) return { publicKey: normalizePem(envValue), source: 'env' };

  const keyFile = typeof options.keyFile === 'string' ? options.keyFile.trim() : '';
  if (keyFile) {
    try {
      if (fs.existsSync(keyFile) && fs.statSync(keyFile).isFile()) {
        const text = normalizePem(fs.readFileSync(keyFile, 'utf8'));
        if (text) return { publicKey: text, source: 'file' };
        warn(`更新公钥文件为空，已忽略：${keyFile}`);
      } else {
        warn(`更新公钥文件不存在，已忽略：${keyFile}`);
      }
    } catch (error) {
      warn(`读取更新公钥文件失败，已忽略：${keyFile}（${error.message}）`);
    }
  }

  const configValue = typeof options.configValue === 'string' ? options.configValue.trim() : '';
  if (configValue) return { publicKey: normalizePem(configValue), source: 'config' };
  return { publicKey: '', source: 'none' };
}

/**
 * 把 `recoverInterruptedApply` 的返回值压成可放进 `getState().updateRecovery` 的摘要。
 * 只保留 `{ recovered, action, reason }`，避免把 `dir`/`dirs` 全量塞进状态快照。
 *
 * @param {{recovered?: boolean, action?: string, reason?: string}|null} result
 * @returns {{recovered: boolean, action: 'restored-old'|'cleaned'|'noop'|'error', reason: string|null}}
 */
function summarizeRecovery(result) {
  if (!result || typeof result !== 'object') {
    return { recovered: false, action: 'error', reason: '自愈未返回结果' };
  }
  const allowed = ['restored-old', 'cleaned', 'noop', 'error'];
  return {
    recovered: Boolean(result.recovered),
    action: allowed.includes(result.action) ? result.action : 'error',
    reason: typeof result.reason === 'string' && result.reason ? result.reason : null,
  };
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

  /** 替换事务日志路径：appDir 同级兄弟文件，可由 appDir 路径确定性推导。 */
  _journalPath() {
    return `${this.appDir}.update-journal.json`;
  }

  /**
   * 写替换事务日志（best-effort，失败不阻断更新流程）。
   * phase: swapping（换目录开始前）/ done（换目录成功）/ failed（失败已回滚）。
   */
  _writeJournal(payload) {
    try {
      fs.writeFileSync(
        this._journalPath(),
        `${JSON.stringify({ ...payload, at: new Date().toISOString() }, null, 2)}\n`,
        'utf8',
      );
      return true;
    } catch (error) {
      this._log('ERROR', `写入替换事务日志失败：${error.message}`);
      return false;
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
    // fail-closed：无公钥即拒绝下载，且对清单复核签名（不因 check() 已验过而跳过）。
    if (!this.publicKey) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: '未配置更新公钥，拒绝下载更新包' };
    }
    const signature = verifyManifestSignature(manifest, this.publicKey);
    if (!signature.ok) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: signature.reason };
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
   * 应用整包更新：校验 → 备份 → 原子替换 → 迁移 config → 失败自动回滚。
   * apply()/rollback() 必须在应用退出后调用（Windows 目录锁）。
   * @param {string} packagePath
   * @param {object} manifest
   * @param {{failAfterBackup?: boolean, maxExtractBytes?: number}} [options]
   *   failAfterBackup 仅供回滚实测；maxExtractBytes 覆盖解压总量上限（默认 3 GiB）
   */
  async apply(packagePath, manifest, options = {}) {
    const appDir = assertSafeAppDir(this.appDir);
    if (!packagePath || !fs.existsSync(packagePath)) {
      return { ok: false, code: 'PACKAGE_MISSING', reason: `更新包不存在：${packagePath}` };
    }
    const validation = this._validateApplyManifest(manifest);
    if (!validation.ok) return validation;

    // 包体大小一致性（清单声明时才校验；用于尽早拦下截断包）
    const actualSize = fs.statSync(packagePath).size;
    if (manifest.size !== undefined && manifest.size !== null) {
      if (!Number.isInteger(Number(manifest.size)) || Number(manifest.size) !== actualSize) {
        return {
          ok: false,
          code: 'PACKAGE_SIZE_MISMATCH',
          reason: `更新包大小不符（期望 ${manifest.size}，实际 ${actualSize}）`,
        };
      }
    }
    // 整包 sha256 无条件校验（_validateApplyManifest 已保证其为 64 位十六进制）
    const actual = await sha256File(packagePath);
    if (actual !== String(manifest.sha256).toLowerCase()) {
      return {
        ok: false,
        code: 'SHA256_MISMATCH',
        reason: `更新包 sha256 校验失败（期望 ${manifest.sha256}，实际 ${actual}）`,
      };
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
      await extractTarGz(packagePath, staging, { maxExtractBytes: options.maxExtractBytes });
      const problem = await this._verifyManifestFiles(staging, manifest);
      if (problem) return problem;
      return await this._applyStaging(staging, manifest, options, workingRoot);
    } catch (error) {
      if (error && error.code === 'ARCHIVE_TOO_LARGE') {
        fs.rmSync(workingRoot, { recursive: true, force: true });
      }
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
    // 差分基线必须与真实安装版本强一致：清单声明的 from 必须等于 this.appVersion。
    if (typeof diff.from !== 'string' || !diff.from.trim()) {
      return {
        ok: false,
        code: 'DELTA_SOURCE_MISMATCH',
        reason: `清单缺少 diff.from，无法确认差分基线（appVersion=${this.appVersion}）`,
      };
    }
    if (diff.from !== this.appVersion) {
      return {
        ok: false,
        code: 'DELTA_SOURCE_MISMATCH',
        reason: `差分基线不是当前安装版本（diff.from=${diff.from}，appVersion=${this.appVersion}）`,
      };
    }
    if (descriptor.from && manifest.diff.from && descriptor.from !== manifest.diff.from) {
      return {
        ok: false,
        code: 'DELTA_SOURCE_MISMATCH',
        reason: `差分源版本不符（descriptor=${descriptor.from}，manifest=${manifest.diff.from}，appVersion=${this.appVersion}）`,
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

  /**
   * 校验 apply/applyDelta 共用前置条件：fail-closed 门禁。
   * 顺序：版本格式 → 公钥存在 → 验签 → 整包 sha256 → files 清单 → 降级保护。
   * 任何一项缺字段都视为拒绝（不再存在“缺字段即跳过”的分支）。
   */
  _validateApplyManifest(manifest) {
    const version = manifest && manifest.version;
    if (!version || !parseVersion(version)) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单版本号非法' };
    }
    if (!this.publicKey) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: '未配置更新公钥，拒绝应用更新' };
    }
    const signature = verifyManifestSignature(manifest, this.publicKey);
    if (!signature.ok) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: signature.reason };
    }
    if (typeof manifest.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(manifest.sha256)) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 sha256 缺失或非 64 位十六进制' };
    }
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 files 必须是非空数组' };
    }
    for (const entry of manifest.files) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 files 条目必须是对象' };
      }
      if (typeof entry.path !== 'string' || !entry.path.trim()) {
        return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 files 条目缺少 path' };
      }
      if (typeof entry.sha256 !== 'string' || !entry.sha256.trim()) {
        return { ok: false, code: 'MANIFEST_INVALID', reason: `清单 files 条目缺少 sha256：${entry.path}` };
      }
    }
    let direction;
    try {
      direction = compareVersions(version, this.appVersion);
    } catch (error) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: `无法比较版本：${error.message}` };
    }
    if (direction <= 0) {
      return {
        ok: false,
        code: 'DOWNGRADE_REJECTED',
        reason: `拒绝降级/重装应用更新（清单 ${version} 不高于当前 ${this.appVersion}）；回退请使用 rollback()`,
      };
    }
    return { ok: true };
  }

  /** 逐文件校验 manifest.files；返回 null 表示通过。 */
  async _verifyManifestFiles(root, manifest) {
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 files 为空，拒绝应用更新' };
    }
    for (const entry of manifest.files) {
      if (!entry || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') {
        return { ok: false, code: 'MANIFEST_INVALID', reason: '清单 files 条目缺少 path/sha256' };
      }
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
    const newDir = `${appDir}.update-new-${process.pid}`;
    const oldDir = `${appDir}.update-old-${process.pid}`;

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

      // 1) 在 appDir 的同卷兄弟目录构建完整新目录：staging 内容 + preserve 快照。
      //    构建期间 appDir 保持原样可用，中断只会留下 .update-new-<pid> 残留。
      fs.rmSync(newDir, { recursive: true, force: true });
      fs.mkdirSync(newDir, { recursive: true });
      for (const entry of fs.readdirSync(staging)) {
        fs.cpSync(path.join(staging, entry), path.join(newDir, entry), { recursive: true, force: true });
      }
      for (const entry of this.preserve) {
        const from = path.join(preservedRoot, entry);
        if (!fs.existsSync(from)) continue;
        fs.rmSync(path.join(newDir, entry), { recursive: true, force: true });
        fs.cpSync(from, path.join(newDir, entry), { recursive: true, force: true });
      }
      this._writeJournal({
        phase: 'swapping',
        from: previousVersion,
        to: version,
        appDir,
        oldDir,
        newDir,
      });

      // 2) 两次 rename 完成换目录：appDir → .update-old-<pid>，.update-new-<pid> → appDir。
      //    第二次失败必须把 old 改回 appDir，保证安装目录至少处于一个完整状态。
      fs.rmSync(oldDir, { recursive: true, force: true });
      fs.renameSync(appDir, oldDir);
      try {
        fs.renameSync(newDir, appDir);
      } catch (error) {
        try {
          fs.renameSync(oldDir, appDir);
        } catch (restoreError) {
          this._log('ERROR', `换目录回退失败，旧目录保留在 ${oldDir}：${restoreError.message}`);
        }
        throw error;
      }
      this._writeJournal({
        phase: 'done',
        from: previousVersion,
        to: version,
        appDir,
        oldDir,
        newDir,
      });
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
      try {
        fs.rmSync(newDir, { recursive: true, force: true });
      } catch (_cleanupError) {
        // 清理失败不影响错误上报，残留目录由 recoverInterruptedApply 兜底
      }
      this._writeJournal({
        phase: 'failed',
        from: previousVersion,
        to: version,
        appDir,
        oldDir,
        newDir,
        code: error.code || 'APPLY_FAILED',
        reason: error.message,
      });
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
  DEFAULT_MAX_EXTRACT_BYTES,
  canonicalJson,
  signManifest,
  verifyManifestSignature,
  compareVersions,
  parseVersion,
  sha256File,
  extractTarGz,
  normalizeArchivePath,
  recoverInterruptedApply,
  resolveUpdaterConfigPath,
  resolveUpdaterPublicKey,
  summarizeRecovery,
};
