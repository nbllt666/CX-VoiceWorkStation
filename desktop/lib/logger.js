'use strict';

/**
 * 轮转日志：单文件 10MB × 5 份，供内置日志窗口与诊断包读取。
 * 输出格式对齐 rules-0：`[timestamp] [INFO/ERROR] [elapsed] message`。
 */

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 10 * 1024 * 1024;
const KEEP_FILES = 5;

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function timestamp(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

class RotatingLogger {
  constructor(dir, options = {}) {
    this.dir = dir;
    this.filePath = path.join(dir, options.fileName || 'app.log');
    this.maxBytes = options.maxBytes || MAX_BYTES;
    this.keepFiles = options.keepFiles || KEEP_FILES;
    this.startedAt = Date.now();
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _rotate() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const size = fs.statSync(this.filePath).size;
      if (size < this.maxBytes) return;
      for (let index = this.keepFiles - 1; index >= 1; index -= 1) {
        const src = `${this.filePath}.${index}`;
        const dst = `${this.filePath}.${index + 1}`;
        if (!fs.existsSync(src)) continue;
        if (index + 1 > this.keepFiles) {
          fs.rmSync(src, { force: true });
        } else {
          fs.rmSync(dst, { force: true });
          fs.renameSync(src, dst);
        }
      }
      fs.rmSync(`${this.filePath}.1`, { force: true });
      fs.renameSync(this.filePath, `${this.filePath}.1`);
    } catch (_error) {
      // 轮转失败不得影响主流程
    }
  }

  log(level, message, source = 'desktop') {
    const elapsed = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    const line = `[${timestamp()}] [${level}] [${elapsed}s] [${source}] ${message}`;
    try {
      this._rotate();
      fs.appendFileSync(this.filePath, `${line}\n`, 'utf8');
    } catch (_error) {
      // 日志写盘失败不得中断进程管理
    }
    return line;
  }

  info(message, source) {
    return this.log('INFO', message, source);
  }

  error(message, source) {
    return this.log('ERROR', message, source);
  }

  /** 读取末尾 lines 行（跨轮转文件向前回溯）。 */
  tail(lines = 2000) {
    const limit = Math.max(1, Number(lines) || 2000);
    const collected = [];
    const files = [this.filePath];
    for (let index = 1; index <= this.keepFiles; index += 1) {
      files.push(`${this.filePath}.${index}`);
    }
    for (const file of files) {
      if (collected.length >= limit) break;
      let content;
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch (_error) {
        continue;
      }
      const fileLines = content.split(/\r?\n/).filter(Boolean);
      const needed = limit - collected.length;
      collected.unshift(...fileLines.slice(-needed));
    }
    return collected.slice(-limit);
  }
}

module.exports = { RotatingLogger, timestamp };
