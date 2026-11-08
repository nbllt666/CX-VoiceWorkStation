'use strict';

/**
 * 环境体检与诊断包：版本、脱敏配置、体检结果、末 2000 行日志。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { resolveInterpreter } = require('./python');
const { inspectPorts } = require('./ports');

const SECRET_KEY = /(pass(word)?|secret|token|api[_-]?key|credential|auth)/i;

function nearestExisting(target) {
  let current = target;
  for (let index = 0; index < 8; index += 1) {
    if (current && fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function diskInfo(target) {
  const probePath = nearestExisting(target);
  if (!probePath) {
    return { ok: false, target, reason: '路径不可访问' };
  }
  try {
    const stat = fs.statfsSync(probePath);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    return {
      ok: true,
      target,
      probePath,
      totalGB: Number((totalBytes / 1024 ** 3).toFixed(1)),
      freeGB: Number((freeBytes / 1024 ** 3).toFixed(1)),
    };
  } catch (error) {
    return { ok: false, target, reason: error.message };
  }
}

function gpuInfo() {
  const result = spawnSync(
    'nvidia-smi',
    ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'],
    { timeout: 5000, windowsHide: true, encoding: 'utf8' },
  );
  if (result.error || result.status !== 0) {
    return {
      ok: false,
      available: false,
      reason: '未检测到 nvidia-smi（无 GPU 时可用 CPU 推理，速度较慢）',
    };
  }
  const devices = (result.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, memory, driver] = line.split(',').map((item) => item.trim());
      return { name, memory, driver };
    });
  return { ok: devices.length > 0, available: devices.length > 0, devices };
}

function ffmpegInfo(configuredPath) {
  if (configuredPath && fs.existsSync(configuredPath)) {
    const result = spawnSync(configuredPath, ['-version'], {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf8',
    });
    const firstLine = (result.stdout || '').split(/\r?\n/)[0] || '';
    return {
      ok: result.status === 0,
      path: configuredPath,
      version: firstLine.trim() || null,
    };
  }
  const result = spawnSync('ffmpeg', ['-version'], {
    timeout: 5000,
    windowsHide: true,
    encoding: 'utf8',
  });
  const firstLine = (result.stdout || '').split(/\r?\n/)[0] || '';
  return {
    ok: result.status === 0,
    path: result.status === 0 ? 'ffmpeg（PATH）' : null,
    version: firstLine.trim() || null,
    reason: result.status === 0 ? undefined : '未找到 ffmpeg（MP3 导出将不可用）',
  };
}

/**
 * 首启向导与诊断包共用的环境体检。
 * @param {{projectRoot: string, config: object, interpreters?: object}} options
 */
async function runEnvironmentCheck(options) {
  const { projectRoot, config } = options;
  const interpreter = options.interpreters || resolveInterpreter(projectRoot);
  const ports = await inspectPorts(config.portRange);
  return {
    checkedAt: new Date().toISOString(),
    interpreter: {
      ok: Boolean(interpreter.exe),
      exe: interpreter.exe,
      version: interpreter.version,
      source: interpreter.source,
      error: interpreter.error,
      candidates: (interpreter.candidates || []).map((item) => ({
        source: item.source,
        path: item.path,
        ok: item.ok,
        version: item.version || null,
        reason: item.reason || null,
      })),
    },
    disk: diskInfo(config.dataRoot),
    gpu: gpuInfo(),
    ffmpeg: ffmpegInfo(config.ffmpegPath),
    ports: ports.map((item) => ({
      port: item.port,
      inUse: item.inUse,
      healthy: Boolean(item.health && item.health.ok),
    })),
  };
}

/** 递归脱敏：命中密钥语义的键替换为 `***`。 */
function redact(value, depth = 0) {
  if (depth > 12) return '[depth-limit]';
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) {
      output[key] = typeof item === 'string' && item ? '***' : item;
    } else {
      output[key] = redact(item, depth + 1);
    }
  }
  return output;
}

function diagnosticsFileName(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `CX-VWS-diagnostics-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
}

/**
 * 生成诊断包内容（JSON 可序列化）。
 */
function buildDiagnostics(payload) {
  const { app, backend, config, envCheck, logger, desktopHome, projectRoot } = payload;
  const state = backend.snapshot();
  return {
    format: 'cx-vws-diagnostics/1',
    generatedAt: new Date().toISOString(),
    versions: {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
    },
    paths: {
      projectRoot,
      desktopHome,
      dataRoot: config.dataRoot,
      engineRoot: config.engineRoot,
      logFile: logger.filePath,
    },
    backend: state,
    environment: envCheck,
    config: redact(config.raw),
    logs: logger.tail(2000),
  };
}

function writeDiagnostics(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return filePath;
}

module.exports = {
  runEnvironmentCheck,
  buildDiagnostics,
  writeDiagnostics,
  diagnosticsFileName,
  redact,
  diskInfo,
  gpuInfo,
  ffmpegInfo,
};
