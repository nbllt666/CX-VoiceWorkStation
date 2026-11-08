'use strict';

/**
 * 引擎安装器驱动：spawn `tools/install_svc_engine.py --json-events`，
 * 逐行解析 JSON 事件推送给首启向导；支持取消（结束整棵进程树）。
 */

const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const { killProcessTreeSync } = require('./backend');

class EngineInstaller extends EventEmitter {
  constructor(options) {
    super();
    this.projectRoot = options.projectRoot;
    this.pythonExe = options.pythonExe;
    this.scriptPath = options.scriptPath;
    this.logger = options.logger;
    this.child = null;
  }

  get running() {
    return Boolean(this.child);
  }

  start({ engine, mirror = 'hf', device = 'auto', cacheDir = null }) {
    if (this.child) {
      throw new Error('已有安装任务在进行中');
    }
    if (!engine) {
      throw new Error('缺少引擎参数');
    }
    const args = [
      this.scriptPath,
      '--engine', engine,
      '--mirror', mirror,
      '--device', device,
      '--json-events',
    ];
    if (cacheDir) args.push('--cache-dir', cacheDir);

    this.logger.info(`引擎安装开始：${args.join(' ')}`, 'installer');
    this.emit('event', { event: 'spawn', command: args.join(' '), engine });

    const child = spawn(this.pythonExe, args, {
      cwd: this.projectRoot,
      env: {
        ...process.env,
        PYTHONPATH: this.projectRoot,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    const consume = (stream, fallbackEvent) => {
      let buffered = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() || '';
        for (const line of lines) {
          this._handleLine(line, fallbackEvent);
        }
      });
      stream.on('end', () => {
        if (buffered.trim()) this._handleLine(buffered, fallbackEvent);
      });
    };
    consume(child.stdout, 'output');
    consume(child.stderr, 'stderr');

    child.on('error', (error) => {
      this.logger.error(`安装进程错误：${error.message}`, 'installer');
      this.emit('event', { event: 'error', message: error.message });
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      this.logger.info(`引擎安装退出：code=${code}, signal=${signal || '-'}`, 'installer');
      this.emit('event', { event: 'process_exit', code, signal: signal || null });
    });

    return { started: true, pid: child.pid };
  }

  _handleLine(rawLine, fallbackEvent) {
    const line = String(rawLine).trim();
    if (!line) return;
    if (fallbackEvent === 'stderr') {
      this.logger.error(line, 'installer');
      this.emit('event', { event: 'stderr', message: line });
      return;
    }
    let parsed = null;
    if (line.startsWith('{')) {
      try {
        parsed = JSON.parse(line);
      } catch (_error) {
        parsed = null;
      }
    }
    if (parsed) {
      this.logger.info(`安装事件：${line}`, 'installer');
      this.emit('event', { ...parsed, raw: line });
      return;
    }
    this.logger.info(line, 'installer');
    this.emit('event', { event: 'output', message: line });
  }

  cancel() {
    if (!this.child) return { cancelled: false };
    const pid = this.child.pid;
    this.logger.error(`用户取消安装，结束进程树 pid=${pid}`, 'installer');
    killProcessTreeSync(pid);
    return { cancelled: true, pid };
  }
}

module.exports = { EngineInstaller };
