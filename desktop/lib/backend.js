'use strict';

/**
 * 后端进程管理：端口自愈、/health 实例握手、spawn uvicorn、状态机与退避重启。
 *
 * 状态机：STARTING → READY → DEGRADED → DEAD
 * 崩溃退避：1/2/4/8s；window_seconds 内达到 max_retries 次重启即熔断为 DEAD。
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');

const { httpHealth, httpProbe, probeTcp, portSequence } = require('./ports');
const { resolveInterpreter } = require('./python');

const STATES = Object.freeze({
  STARTING: 'STARTING',
  READY: 'READY',
  DEGRADED: 'DEGRADED',
  DEAD: 'DEAD',
});

const READY_TIMEOUT_MS = 90000;
const READY_POLL_MS = 800;
const MONITOR_INTERVAL_MS = 5000;
const MONITOR_TIMEOUT_MS = 2000;
const MONITOR_FAILURES = 3;
/**
 * 「可导航」探测间隔：TCP/HTTP 一旦可访问即通知窗口导航，不等 /health READY。
 * 短间隔仅为尽快发现，单个探测有超时上限，不会拖慢状态机。
 */
const NAVIGABLE_POLL_MS = 120;
const NAVIGABLE_PROBE_TIMEOUT_MS = 800;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** 同步结束整棵进程树（Windows: taskkill /T /F）。 */
function killProcessTreeSync(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 15000,
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch (_error) {
    // 进程可能已退出
  }
}

class BackendManager extends EventEmitter {
  constructor(options) {
    super();
    this.projectRoot = options.projectRoot;
    this.desktopHome = options.desktopHome;
    this.config = options.config;
    this.logger = options.logger;
    this.instanceId = options.instanceId;
    this.instanceFile = path.join(this.desktopHome, 'instance.json');
    /**
     * 用户配置路径（P1 #65）：打包态由 main.js 显式传入 userData/config.json，
     * 经 `CXO_VWS_USER_CONFIG` 交给后端读取（空串 = 后端跳过用户配置）。
     * 未传（undefined/null）时不注入该环境变量，保持后端默认（<项目根>/config.json）。
     */
    this.userConfigPath = typeof options.userConfigPath === 'string'
      ? options.userConfigPath
      : null;

    this.state = STATES.STARTING;
    this.detail = '初始化';
    this.port = null;
    this.pid = null;
    this.owned = false;
    this.reused = false;
    this.lastError = null;
    this.python = null;
    // 「端口可导航」（GET /ui/ 返回 200）——早于 /health READY，供窗口抢先导航
    this.navigable = false;
    this.navigableAt = null;

    this.generation = 0;
    this.stopping = false;
    this.restartTimes = [];
    this.restartCount = 0;
    this.healthFailures = 0;

    this.monitorTimer = null;
    this.restartTimer = null;
    this.startupTimer = null;
    this.navigableTimer = null;
  }

  snapshot() {
    return {
      state: this.state,
      detail: this.detail,
      port: this.port,
      pid: this.pid,
      owned: this.owned,
      reused: this.reused,
      navigable: this.navigable,
      navigableAt: this.navigableAt,
      url: this.port ? `http://127.0.0.1:${this.port}/ui/` : null,
      healthUrl: this.port ? `http://127.0.0.1:${this.port}/health` : null,
      lastError: this.lastError,
      python: this.python
        ? { exe: this.python.exe, version: this.python.version, source: this.python.source }
        : null,
      instanceId: this.instanceId,
    };
  }

  setState(next, detail) {
    const changed = this.state !== next;
    this.state = next;
    if (detail) this.detail = detail;
    if (changed) {
      this.logger.info(`状态切换 ${next}：${this.detail}`, 'desktop');
    }
    this.emit('state', this.snapshot());
  }

  _readRecord() {
    try {
      return JSON.parse(fs.readFileSync(this.instanceFile, 'utf8'));
    } catch (_error) {
      return null;
    }
  }

  _writeRecord(patch) {
    const record = { ...(this._readRecord() || {}), instanceId: this.instanceId, ...patch };
    try {
      fs.mkdirSync(this.desktopHome, { recursive: true });
      fs.writeFileSync(this.instanceFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    } catch (_error) {
      // 记录失败不影响进程管理
    }
  }

  /**
   * 实例标记握手：优先比对 /health 的 instance_id；老后端未返回该字段时，
   * 回退为「本机记录 pid 仍存活且端口一致」判定（文档已注明后端补字段的后续项）。
   */
  _isOurInstance(port, body) {
    if (body && typeof body.instance_id === 'string' && body.instance_id) {
      return body.instance_id === this.instanceId;
    }
    const record = this._readRecord();
    if (!record || record.port !== port || !record.pid) return false;
    if (record.instanceId && record.instanceId !== this.instanceId) return false;
    return Boolean(body && body.status === 'healthy') && isPidAlive(record.pid);
  }

  async start() {
    if (this.stopping) return;
    const generation = ++this.generation;
    this._clearTimers();
    this.navigable = false;
    this.navigableAt = null;
    this.setState(STATES.STARTING, '正在启动后端');

    if (!this.python || !this.python.exe) {
      this.python = resolveInterpreter(this.projectRoot);
    }
    if (!this.python.exe) {
      this.lastError = this.python.error;
      this.logger.error(this.lastError, 'desktop');
      this.setState(STATES.DEAD, '缺少可用解释器');
      this.emit('fatal', this.snapshot());
      return;
    }
    this.logger.info(
      `解释器 ${this.python.source}：${this.python.exe}（${this.python.version}）`,
      'desktop',
    );

    let freePort = null;
    for (const port of portSequence(this.config.portRange)) {
      if (generation !== this.generation) return;
      const inUse = await probeTcp(port);
      if (!inUse) {
        freePort = port;
        break;
      }
      const health = await httpHealth(port);
      if (health.ok && this._isOurInstance(port, health.body)) {
        const record = this._readRecord();
        this.port = port;
        this.pid = record && record.pid ? record.pid : null;
        this.owned = false;
        this.reused = true;
        this.lastError = null;
        this.logger.info(`复用已有实例：端口 ${port}（pid=${this.pid || '未知'}）`, 'desktop');
        this.navigable = true;
        this.navigableAt = Date.now();
        this.setState(STATES.READY, '复用已有后端实例');
        this._startMonitor(generation);
        return;
      }
      this.logger.info(`端口 ${port} 被其他进程占用，尝试下一个端口`, 'desktop');
    }

    if (freePort === null) {
      this.lastError = `端口 ${this.config.portRange.start}–${this.config.portRange.end} 均被占用，`
        + '且没有可复用的本应用实例。请关闭占用端口的程序后重试。';
      this.logger.error(this.lastError, 'desktop');
      this.setState(STATES.DEAD, '无可用端口');
      this.emit('fatal', this.snapshot());
      return;
    }

    this.port = freePort;
    this._spawnBackend(generation);
  }

  _spawnBackend(generation) {
    const args = [
      '-m', 'uvicorn', 'workstation.main:app',
      '--host', '127.0.0.1',
      '--port', String(this.port),
      '--workers', '1',
    ];
    const env = {
      ...process.env,
      PYTHONPATH: this.projectRoot,
      CXO_VWS_DATA_ROOT: this.config.dataRoot,
      CXO_VWS_ENGINE_ROOT: this.config.engineRoot,
      CXO_VWS_DESKTOP_INSTANCE_ID: this.instanceId,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
    };
    // 仅当 main.js 明确给出用户配置路径时才覆盖（空串=后端跳过用户配置）。
    if (this.userConfigPath !== null) {
      env.CXO_VWS_USER_CONFIG = this.userConfigPath;
    }

    this.logger.info(`启动后端：${args.join(' ')}（cwd=${this.projectRoot}）`, 'desktop');
    let child;
    try {
      child = spawn(this.python.exe, args, {
        cwd: this.projectRoot,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.lastError = `无法启动后端进程：${error.message}`;
      this.logger.error(this.lastError, 'desktop');
      this.setState(STATES.DEGRADED, '进程启动失败');
      this._scheduleRestart();
      return;
    }

    this.owned = true;
    this.reused = false;
    this.pid = child.pid || null;
    this._writeRecord({ port: this.port, pid: this.pid });
    this.setState(STATES.STARTING, `等待健康检查（端口 ${this.port}）`);

    const pipe = (stream, level) => {
      let buffered = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() || '';
        for (const line of lines) {
          if (line.trim()) this.logger.log(level, line, 'backend');
        }
      });
      stream.on('end', () => {
        if (buffered.trim()) this.logger.log(level, buffered, 'backend');
      });
    };
    pipe(child.stdout, 'INFO');
    pipe(child.stderr, 'ERROR');

    child.on('error', (error) => {
      this.logger.error(`后端进程错误：${error.message}`, 'desktop');
    });

    child.on('exit', (code, signal) => {
      this.logger.error(`后端进程退出（code=${code}, signal=${signal || '-'}）`, 'desktop');
      if (this.pid === child.pid) {
        this.pid = null;
      }
      this.owned = false;
      this._writeRecord({ pid: null, port: this.port });
      if (this.stopping || generation !== this.generation) return;
      this.lastError = `后端进程意外退出（code=${code}${signal ? `, signal=${signal}` : ''}）`;
      this.setState(STATES.DEGRADED, this.lastError);
      this._scheduleRestart();
    });

    this._pollReady(generation);
    this._pollNavigable(generation);
  }

  /**
   * 端口可导航探测：TCP 可连且 GET /ui/ 返回 200 即 emit('navigable')，
   * 不必等 /health 判定 READY。失败按 NAVIGABLE_POLL_MS 短间隔重试，
   * 与 _pollReady 的状态机并行，不改变 READY/DEGRADED/DEAD 语义。
   */
  _pollNavigable(generation) {
    const startedAt = Date.now();
    const tick = async () => {
      this.navigableTimer = null;
      if (generation !== this.generation || this.stopping || this.navigable) return;
      // 子进程退出后由 exit 处理器接管重启，避免对已死端口继续探测
      if (!this.owned || !this.port) return;
      const probe = await httpProbe(this.port, '/ui/', NAVIGABLE_PROBE_TIMEOUT_MS);
      if (generation !== this.generation || this.stopping || this.navigable) return;
      if (probe.ok) {
        this.navigable = true;
        this.navigableAt = Date.now();
        const url = `http://127.0.0.1:${this.port}/ui/`;
        this.logger.info(`后端端口可导航（${this.navigableAt - startedAt}ms）：${url}`, 'desktop');
        this.emit('navigable', {
          port: this.port,
          url,
          elapsedMs: this.navigableAt - startedAt,
        });
        return;
      }
      this.navigableTimer = setTimeout(() => {
        tick().catch(() => {});
      }, NAVIGABLE_POLL_MS);
    };
    this.navigableTimer = setTimeout(() => {
      tick().catch(() => {});
    }, 0);
  }

  _pollReady(generation) {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    const tick = async () => {
      if (generation !== this.generation || this.stopping) return;
      // 子进程已退出时由 exit 处理器接管重启，避免超时分支重复调度
      if (!this.owned) return;
      const health = await httpHealth(this.port);
      if (health.ok && health.body && health.body.status === 'healthy') {
        this.healthFailures = 0;
        this.restartCount = 0;
        this.lastError = null;
        this.setState(STATES.READY, `后端就绪（端口 ${this.port}）`);
        this._startMonitor(generation);
        return;
      }
      if (Date.now() >= deadline) {
        this.lastError = `后端在 ${Math.round(READY_TIMEOUT_MS / 1000)} 秒内未通过 /health 检查`;
        this.logger.error(this.lastError, 'desktop');
        this.setState(STATES.DEGRADED, '启动超时');
        if (this.pid) {
          killProcessTreeSync(this.pid);
        } else {
          this._scheduleRestart();
        }
        return;
      }
      this.startupTimer = setTimeout(tick, READY_POLL_MS);
    };
    this.startupTimer = setTimeout(tick, READY_POLL_MS);
  }

  _startMonitor(generation) {
    this._stopMonitor();
    const tick = async () => {
      if (generation !== this.generation || this.stopping) return;
      if (!this.owned && !this.reused) return;
      const health = await httpHealth(this.port, MONITOR_TIMEOUT_MS);
      if (health.ok && health.body && health.body.status === 'healthy') {
        this.healthFailures = 0;
        return;
      }
      this.healthFailures += 1;
      this.logger.error(
        `健康检查失败（${this.healthFailures}/${MONITOR_FAILURES}）：${health.error || health.status}`,
        'desktop',
      );
      if (this.healthFailures < MONITOR_FAILURES) return;
      this.healthFailures = 0;
      if (this.stopping) return;
      this.lastError = '健康检查连续 3 次失败';
      this.setState(STATES.DEGRADED, this.lastError);
      if (this.owned && this.pid) {
        killProcessTreeSync(this.pid);
      } else {
        // 复用实例没有子进程 exit 事件，需主动清空并调度重启
        this.pid = null;
        this.reused = false;
        this._scheduleRestart();
      }
    };
    this.monitorTimer = setInterval(() => {
      tick().catch(() => {});
    }, MONITOR_INTERVAL_MS);
  }

  _stopMonitor() {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
  }

  _scheduleRestart() {
    if (this.stopping) return;
    const now = Date.now();
    const windowMs = this.config.restart.windowSeconds * 1000;
    this.restartTimes = this.restartTimes.filter((time) => now - time <= windowMs);
    if (this.restartTimes.length >= this.config.restart.maxRetries) {
      this.lastError = `${this.config.restart.windowSeconds} 秒内已重启 ${this.restartTimes.length} 次，`
        + '触发熔断。请查看日志或导出诊断包。';
      this.logger.error(this.lastError, 'desktop');
      this.setState(STATES.DEAD, '熔断');
      this.emit('fatal', this.snapshot());
      return;
    }
    this.restartTimes.push(now);
    const backoff = this.config.restart.backoffSeconds;
    const waitSeconds = backoff[Math.min(this.restartCount, backoff.length - 1)];
    this.restartCount += 1;
    this.logger.info(`第 ${this.restartCount} 次重启将在 ${waitSeconds}s 后进行`, 'desktop');
    this.setState(STATES.STARTING, `${waitSeconds}s 后重试（第 ${this.restartCount} 次）`);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start().catch((error) => {
        this.logger.error(`重启失败：${error.message}`, 'desktop');
      });
    }, Math.max(0, waitSeconds) * 1000);
  }

  _clearTimers() {
    this._stopMonitor();
    if (this.navigableTimer) {
      clearTimeout(this.navigableTimer);
      this.navigableTimer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
  }

  async stop() {
    this.stopping = true;
    this.generation += 1;
    this._clearTimers();
    this.navigable = false;
    const pid = this.pid;
    this.owned = false;
    this.reused = false;

    if (pid) {
      if (process.platform === 'win32') {
        // Windows 上 `process.kill(pid,'SIGTERM')` 等价于 TerminateProcess：目标进程立刻消失，
        // 后续「未退出则 taskkill /T /F」分支永远不会执行，uvicorn 派生的孙进程（引擎推理、
        // ffmpeg 等）会残留。故 Windows 首选 taskkill /T /F，直接结束整棵进程树。
        this.logger.info(`停止后端（pid=${pid}）：taskkill /T /F，最多等待 3s`, 'desktop');
        killProcessTreeSync(pid);
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && isPidAlive(pid)) {
          await delay(200);
        }
        if (isPidAlive(pid)) {
          this.logger.error(`进程树 3s 内未退出，再次执行 taskkill /T /F（pid=${pid}）`, 'desktop');
          killProcessTreeSync(pid);
          await delay(300);
        }
      } else {
        this.logger.info(`停止后端（pid=${pid}）：SIGTERM → 3s → SIGKILL`, 'desktop');
        try {
          process.kill(pid, 'SIGTERM');
        } catch (_error) {
          // 进程可能已退出
        }
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && isPidAlive(pid)) {
          await delay(200);
        }
        if (isPidAlive(pid)) {
          this.logger.error(`SIGTERM 3s 未退出，发送 SIGKILL（pid=${pid}）`, 'desktop');
          try {
            process.kill(pid, 'SIGKILL');
          } catch (_error) {
            // 进程可能已退出
          }
          await delay(300);
        }
      }
    }
    this.pid = null;
    this._writeRecord({ pid: null, port: this.port });
    this.setState(STATES.DEAD, '已停止');
  }

  async restart() {
    this.logger.info('手动重启后端', 'desktop');
    await this.stop();
    this.stopping = false;
    this.restartTimes = [];
    this.restartCount = 0;
    this.healthFailures = 0;
    await this.start();
  }
}

module.exports = {
  BackendManager,
  STATES,
  killProcessTreeSync,
  isPidAlive,
};
