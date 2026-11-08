'use strict';

/**
 * 块级差分（blockmap delta）公共模块。
 *
 * 目标：把「v1 安装目录 → v2 安装目录」的更新压缩成
 *   - `*.patch`：只含变更块字节
 *   - `*.delta.json`：目标文件清单 + 每个目标块的来源（旧文件块 / patch 偏移）
 *
 * 只对「内容变化的文件」生成差分；未变化文件由安装目录原地保留，
 * 删除文件以 op=remove 记录。客户端重建后逐文件校验 SHA256。
 *
 * 设计约束：
 * - 纯 CommonJS、无第三方依赖，构建脚本与 updater 共用；
 * - 路径必须相对且不得越界（与 updater 的 tar 解包同一安全口径）；
 * - 块哈希使用 SHA256；同哈希块优先复用旧文件，找不到才写入 patch。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DELTA_FORMAT = 'cx-vws-blockmap-delta/1';
const DEFAULT_BLOCK_SIZE = 32 * 1024;

class BlockmapError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function digestBlock(buffer) {
  return sha256(buffer);
}

/** 路径安全校验：相对路径、无 `..`、无反斜杠越界。 */
function normalizeRelative(raw) {
  const value = String(raw || '').replace(/\\/g, '/');
  if (!value || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new BlockmapError('UNSAFE_PATH', `非法路径：${raw}`);
  }
  const normalized = path.posix.normalize(value);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new BlockmapError('UNSAFE_PATH', `越界路径：${raw}`);
  }
  return normalized;
}

function safeJoin(root, relative) {
  const target = path.join(root, ...normalizeRelative(relative).split('/'));
  const resolvedRoot = path.resolve(root);
  if (!path.resolve(target).startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new BlockmapError('UNSAFE_PATH', `路径越界：${relative}`);
  }
  return target;
}

function listFiles(root, base = root) {
  const output = [];
  if (!fs.existsSync(root)) return output;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      output.push(...listFiles(full, base));
    } else if (entry.isFile()) {
      output.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return output.sort();
}

function readFileSafe(root, relative) {
  return fs.readFileSync(safeJoin(root, relative));
}

/** 把 buffer 切成固定大小的块（最后一块可短）。 */
function splitBlocks(buffer, blockSize) {
  const blocks = [];
  for (let offset = 0; offset < buffer.length; offset += blockSize) {
    blocks.push(buffer.subarray(offset, Math.min(offset + blockSize, buffer.length)));
  }
  return blocks.length ? blocks : [Buffer.alloc(0)];
}

/**
 * 构建 v1→v2 的块级差分。
 * @param {string} oldRoot 旧安装目录
 * @param {string} newRoot 新安装目录
 * @param {object} [options]
 * @param {number} [options.blockSize]
 * @param {string} [options.from]
 * @param {string} [options.to]
 * @param {string} [options.outputDir] 写入 patch/delta；缺省仅返回内存结果
 * @returns {{descriptor: object, patch: Buffer, stats: object}}
 */
function buildDelta(oldRoot, newRoot, options = {}) {
  const blockSize = Number(options.blockSize) > 0
    ? Math.floor(Number(options.blockSize))
    : DEFAULT_BLOCK_SIZE;
  const oldFiles = listFiles(oldRoot);
  const newFiles = listFiles(newRoot);
  const oldSet = new Set(oldFiles);
  const newSet = new Set(newFiles);

  const entries = [];
  const patchChunks = [];
  let patchBytes = 0;
  let blocksPatched = 0;
  let blocksReused = 0;
  let changedFiles = 0;

  for (const relative of newFiles) {
    const newBuffer = readFileSafe(newRoot, relative);
    const newSha = sha256(newBuffer);
    const oldExists = oldSet.has(relative);
    if (oldExists) {
      const oldBuffer = readFileSafe(oldRoot, relative);
      if (sha256(oldBuffer) === newSha) continue; // 未变化，安装目录原地保留
      changedFiles += 1;

      const oldBlockMap = new Map();
      for (const block of splitBlocks(oldBuffer, blockSize)) {
        const hash = digestBlock(block);
        if (!oldBlockMap.has(hash)) oldBlockMap.set(hash, block);
      }

      const blocks = [];
      for (const block of splitBlocks(newBuffer, blockSize)) {
        const hash = digestBlock(block);
        if (oldBlockMap.has(hash)) {
          blocksReused += 1;
          blocks.push({ sha256: hash, length: block.length, patchOffset: null });
        } else {
          blocksPatched += 1;
          const patchOffset = patchBytes;
          patchChunks.push(block);
          patchBytes += block.length;
          blocks.push({ sha256: hash, length: block.length, patchOffset });
        }
      }
      entries.push({
        path: relative, op: 'replace', size: newBuffer.length, sha256: newSha, blocks,
      });
    } else {
      changedFiles += 1;
      const blocks = [];
      for (const block of splitBlocks(newBuffer, blockSize)) {
        const hash = digestBlock(block);
        blocksPatched += 1;
        const patchOffset = patchBytes;
        patchChunks.push(block);
        patchBytes += block.length;
        blocks.push({ sha256: hash, length: block.length, patchOffset });
      }
      entries.push({
        path: relative, op: 'add', size: newBuffer.length, sha256: newSha, blocks,
      });
    }
  }

  for (const relative of oldFiles) {
    if (!newSet.has(relative)) {
      entries.push({ path: relative, op: 'remove' });
    }
  }

  const descriptor = {
    format: DELTA_FORMAT,
    blockSize,
    from: options.from || '',
    to: options.to || '',
    files: entries,
  };
  const patch = Buffer.concat(patchChunks);
  descriptor.patchSha256 = sha256(patch);
  descriptor.patchSize = patch.length;

  if (options.outputDir) {
    fs.mkdirSync(options.outputDir, { recursive: true });
    fs.writeFileSync(path.join(options.outputDir, 'update.patch'), patch);
    fs.writeFileSync(
      path.join(options.outputDir, 'update.delta.json'),
      `${JSON.stringify(descriptor)}\n`,
      'utf8',
    );
  }

  return {
    descriptor,
    patch,
    stats: {
      blockSize,
      changedFiles,
      addedFiles: entries.filter((entry) => entry.op === 'add').length,
      removedFiles: entries.filter((entry) => entry.op === 'remove').length,
      replacedFiles: entries.filter((entry) => entry.op === 'replace').length,
      blocksPatched,
      blocksReused,
      patchBytes: patch.length,
    },
  };
}

/**
 * 把差分应用到 staging：
 * - 以旧目录为基底复制（保留未变化文件）；
 * - replace/add 用旧块 + patch 块重建；
 * - remove 删除；
 * - 每个重建文件校验 size + sha256。
 *
 * @param {string} oldRoot 旧安装目录（只读）
 * @param {string} stagingRoot 已存在的 staging 目录（通常为旧目录副本）
 * @param {object} descriptor 差分描述
 * @param {string} patchPath patch 文件路径
 * @returns {object} 统计
 */
function applyDelta(oldRoot, stagingRoot, descriptor, patchPath) {
  if (!descriptor || descriptor.format !== DELTA_FORMAT) {
    throw new BlockmapError('DELTA_INVALID', `差分格式不是 ${DELTA_FORMAT}`);
  }
  const blockSize = Number(descriptor.blockSize) || DEFAULT_BLOCK_SIZE;
  const patch = fs.readFileSync(patchPath);
  if (descriptor.patchSha256 && sha256(patch) !== String(descriptor.patchSha256).toLowerCase()) {
    throw new BlockmapError('PATCH_HASH_MISMATCH', 'patch sha256 校验失败');
  }

  let filesApplied = 0;
  let blocksReused = 0;
  let blocksPatched = 0;
  for (const entry of descriptor.files || []) {
    const relative = normalizeRelative(entry.path);
    const target = safeJoin(stagingRoot, relative);
    if (entry.op === 'remove') {
      fs.rmSync(target, { force: true });
      filesApplied += 1;
      continue;
    }
    if (entry.op !== 'replace' && entry.op !== 'add') {
      throw new BlockmapError('DELTA_INVALID', `未知 op：${entry.op}（${entry.path}）`);
    }

    let oldBlocks = null;
    if (entry.op === 'replace') {
      const source = safeJoin(oldRoot, relative);
      if (!fs.existsSync(source)) {
        throw new BlockmapError('SOURCE_MISSING', `旧文件缺失，无法差分：${entry.path}`);
      }
      const oldBuffer = fs.readFileSync(source);
      oldBlocks = new Map();
      for (const block of splitBlocks(oldBuffer, blockSize)) {
        const hash = digestBlock(block);
        if (!oldBlocks.has(hash)) oldBlocks.set(hash, block);
      }
    }

    const chunks = [];
    for (const block of entry.blocks || []) {
      const length = Number(block.length);
      if (!Number.isInteger(length) || length < 0 || length > blockSize) {
        throw new BlockmapError('DELTA_INVALID', `块长度非法：${entry.path}`);
      }
      let data;
      if (block.patchOffset === null || block.patchOffset === undefined) {
        data = oldBlocks && oldBlocks.get(block.sha256);
        if (!data) {
          throw new BlockmapError('DELTA_INVALID', `旧文件缺少可复用块：${entry.path}`);
        }
        blocksReused += 1;
      } else {
        const offset = Number(block.patchOffset);
        if (!Number.isInteger(offset) || offset < 0 || offset + length > patch.length) {
          throw new BlockmapError('DELTA_INVALID', `patch 偏移越界：${entry.path}`);
        }
        data = patch.subarray(offset, offset + length);
        blocksPatched += 1;
      }
      if (digestBlock(data) !== String(block.sha256).toLowerCase()) {
        throw new BlockmapError('DELTA_BLOCK_MISMATCH', `块哈希不符：${entry.path}`);
      }
      chunks.push(data);
    }

    const rebuilt = Buffer.concat(chunks);
    if (rebuilt.length !== Number(entry.size) || sha256(rebuilt) !== String(entry.sha256).toLowerCase()) {
      throw new BlockmapError('DELTA_FILE_MISMATCH', `重建文件校验失败：${entry.path}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, rebuilt);
    filesApplied += 1;
  }

  return { filesApplied, blocksReused, blocksPatched, patchBytes: patch.length };
}

module.exports = {
  DELTA_FORMAT,
  DEFAULT_BLOCK_SIZE,
  BlockmapError,
  buildDelta,
  applyDelta,
  listFiles,
  normalizeRelative,
  safeJoin,
  sha256,
};
