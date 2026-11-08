'use strict';

/**
 * 生成块级差分包：node scripts/make-blockmap-diff.js <oldDir> <newDir> <outDir> [options]
 *   --block-size=32768  块大小（字节）
 *   --from=1.0.0        源版本（写入 descriptor）
 *   --to=2.0.0          目标版本
 *
 * 产出：
 *   <outDir>/update.patch       仅变更块字节
 *   <outDir>/update.delta.json  目标文件清单 + 块来源
 *
 * 退出码：0 成功；2 参数错误；1 执行失败。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildDelta, DEFAULT_BLOCK_SIZE } = require('../lib/blockmap');

function parseArgs(argv) {
  const positional = [];
  const options = { blockSize: DEFAULT_BLOCK_SIZE, from: '', to: '' };
  for (const item of argv) {
    if (item.startsWith('--block-size=')) options.blockSize = Number(item.slice('--block-size='.length));
    else if (item.startsWith('--from=')) options.from = item.slice('--from='.length);
    else if (item.startsWith('--to=')) options.to = item.slice('--to='.length);
    else positional.push(item);
  }
  return { positional, options };
}

function main() {
  const { positional, options } = parseArgs(process.argv.slice(2));
  if (positional.length !== 3) {
    console.error('用法: node scripts/make-blockmap-diff.js <oldDir> <newDir> <outDir> [--block-size=32768] [--from=x] [--to=y]');
    return 2;
  }
  const [oldDir, newDir, outDir] = positional;
  for (const dir of [oldDir, newDir]) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      console.error(`目录不存在：${dir}`);
      return 2;
    }
  }
  if (!Number.isInteger(options.blockSize) || options.blockSize <= 0) {
    console.error(`block-size 非法：${options.blockSize}`);
    return 2;
  }

  const result = buildDelta(oldDir, newDir, { ...options, outputDir: outDir });
  const descriptorPath = path.join(outDir, 'update.delta.json');
  const patchPath = path.join(outDir, 'update.patch');
  const descriptorBuffer = fs.readFileSync(descriptorPath);
  const descriptorSha256 = crypto.createHash('sha256').update(descriptorBuffer).digest('hex');
  console.log(JSON.stringify({
    ok: true,
    descriptor: descriptorPath,
    descriptorSha256,
    patch: patchPath,
    patchSha256: result.descriptor.patchSha256,
    patchSize: result.patch.length,
    stats: result.stats,
  }, null, 2));
  return 0;
}

process.exitCode = main();
