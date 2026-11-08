'use strict';

/**
 * 桌面壳配置读取：config.default.json + config.json（用户覆盖）+ 环境变量。
 * 不导入 workstation（桌面壳只做进程管理，不写业务逻辑）。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_RESTART = {
  backoff_seconds: [1, 2, 4, 8],
  max_retries: 3,
  window_seconds: 60,
};

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_error) {
    return null;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, override) {
  if (!isPlainObject(base)) return override;
  if (!isPlainObject(override)) return override === undefined ? base : override;
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    merged[key] = isPlainObject(value) && isPlainObject(base[key])
      ? deepMerge(base[key], value)
      : value;
  }
  return merged;
}

/** "8310-8320" / "8310" -> [8310, 8320] */
function parsePortRange(value) {
  if (!value) return null;
  const match = String(value).trim().match(/^(\d{2,5})(?:\s*[-:,]\s*(\d{2,5}))?$/);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2] || match[1]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > 65535) return null;
  return start <= end ? [start, end] : [end, start];
}

function resolvePath(projectRoot, value) {
  if (!value) return null;
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(projectRoot, value);
}

/** 环境变量数值覆盖（E2E 缩短退避用）；缺省或非法值回退到配置文件值。 */
function envNumber(name, fallback, min = 0) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

/** "0" / "0,0,0" -> [0] / [0,0,0]；空或非法返回空数组（表示不覆盖）。 */
function envBackoffSeconds(name) {
  const raw = process.env[name];
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item) && item >= 0);
}

/**
 * @param {string} projectRoot 项目根（含 config.default.json / workstation / frontend）
 * @param {{dataRoot?: string, engineRoot?: string}} [options] 运行时数据根 / 引擎根
 */
function loadDesktopConfig(projectRoot, options = {}) {
  const defaults = readJson(path.join(projectRoot, 'config.default.json')) || {};
  const overrides = readJson(path.join(projectRoot, 'config.json')) || {};
  const merged = deepMerge(defaults, overrides);
  const desktop = isPlainObject(merged.desktop) ? merged.desktop : {};
  const restart = deepMerge(DEFAULT_RESTART, isPlainObject(desktop.restart) ? desktop.restart : {});

  const envPorts = parsePortRange(process.env.CXO_VWS_DESKTOP_PORTS);
  const configPorts = Array.isArray(desktop.port_range) && desktop.port_range.length >= 2
    ? parsePortRange(`${desktop.port_range[0]}-${desktop.port_range[1]}`)
    : null;
  const ports = envPorts || configPorts || [8200, 8210];

  const backoffFromEnv = envBackoffSeconds('CXO_VWS_DESKTOP_RESTART_BACKOFF');
  const backoff = backoffFromEnv.length
    ? backoffFromEnv
    : Array.isArray(restart.backoff_seconds) && restart.backoff_seconds.length
      ? restart.backoff_seconds.map((item) => Math.max(0, Number(item) || 0))
      : DEFAULT_RESTART.backoff_seconds;

  return {
    projectRoot,
    raw: merged,
    portRange: { start: ports[0], end: ports[1] },
    tray: desktop.tray !== false,
    autostart: desktop.autostart === true,
    restart: {
      backoffSeconds: backoff,
      maxRetries: Math.max(
        1,
        envNumber(
          'CXO_VWS_DESKTOP_RESTART_MAX',
          Number(restart.max_retries) || DEFAULT_RESTART.max_retries,
          1,
        ),
      ),
      windowSeconds: Math.max(
        1,
        envNumber(
          'CXO_VWS_DESKTOP_RESTART_WINDOW',
          Number(restart.window_seconds) || DEFAULT_RESTART.window_seconds,
          1,
        ),
      ),
    },
    updater: isPlainObject(merged.updater) ? merged.updater : {},
    dataRoot: options.dataRoot
      ? path.normalize(options.dataRoot)
      : resolvePath(projectRoot, process.env.CXO_VWS_DATA_ROOT || 'data'),
    engineRoot: options.engineRoot
      ? path.normalize(options.engineRoot)
      : resolvePath(projectRoot, process.env.CXO_VWS_ENGINE_ROOT || 'engines'),
    ffmpegPath: resolvePath(projectRoot, 'tools/ffmpeg/bin/ffmpeg.exe'),
    installerScript: path.join(projectRoot, 'tools', 'install_svc_engine.py'),
  };
}

module.exports = { loadDesktopConfig, readJson, deepMerge, parsePortRange };
