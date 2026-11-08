'use strict';

/**
 * 解释器链（每个候选都实际执行一次版本探测，只接受 CPython 3.13）：
 * - Windows：resources/python → .venv → vendor/python-3.13 → 系统 python
 * - Linux：resources/python/bin/python3 → .venv/bin/python → vendor/python-3.13/bin/python3
 *   → python3.13 → python3
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROBE_CODE = 'import sys, json; print(json.dumps({"major": sys.version_info[0], '
  + '"minor": sys.version_info[1], "micro": sys.version_info[2], "impl": sys.implementation.name}))';

function buildCandidates(projectRoot) {
  const list = [];
  if (process.platform === 'linux') {
    if (process.resourcesPath) {
      list.push({
        source: 'resources',
        path: path.join(process.resourcesPath, 'python', 'bin', 'python3'),
      });
    }
    list.push({
      source: 'venv',
      path: path.join(projectRoot, '.venv', 'bin', 'python'),
    });
    list.push({
      source: 'vendor',
      path: path.join(projectRoot, 'vendor', 'python-3.13', 'bin', 'python3'),
    });
    list.push({ source: 'system', path: 'python3.13' });
    list.push({ source: 'system', path: 'python3' });
    return list;
  }
  if (process.resourcesPath) {
    list.push({
      source: 'resources',
      path: path.join(process.resourcesPath, 'python', 'python.exe'),
    });
  }
  list.push({
    source: 'venv',
    path: path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
  });
  list.push({
    source: 'vendor',
    path: path.join(projectRoot, 'vendor', 'python-3.13', 'python.exe'),
  });
  list.push({ source: 'system', path: 'python' });
  return list;
}

function probeInterpreter(exe, timeoutMs = 20000) {
  if (exe.includes(path.sep) || /\.exe$/i.test(exe)) {
    if (!fs.existsSync(exe)) {
      return { ok: false, reason: '文件不存在' };
    }
  }
  const result = spawnSync(exe, ['-c', PROBE_CODE], {
    timeout: timeoutMs,
    windowsHide: true,
    encoding: 'utf8',
  });
  if (result.error) {
    return { ok: false, reason: `无法执行：${result.error.message}` };
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-1)[0];
    return { ok: false, reason: `版本探测失败（exit ${result.status}）${detail ? `：${detail}` : ''}` };
  }
  let info;
  try {
    info = JSON.parse((result.stdout || '').trim().split(/\r?\n/).slice(-1)[0]);
  } catch (_error) {
    return { ok: false, reason: '版本探测输出不可解析' };
  }
  const version = `${info.major}.${info.minor}.${info.micro}`;
  if (info.impl !== 'cpython') {
    return { ok: false, reason: `非 CPython 解释器（${info.impl}）` };
  }
  if (info.major !== 3 || info.minor !== 13) {
    return { ok: false, reason: `版本为 ${version}，需要 CPython 3.13` };
  }
  return { ok: true, version };
}

/**
 * @returns {{exe: string|null, version: string|null, source: string|null,
 *            candidates: Array<{source: string, path: string, ok: boolean, version?: string, reason?: string}>,
 *            error: string|null}}
 */
function resolveInterpreter(projectRoot) {
  const candidates = [];
  for (const item of buildCandidates(projectRoot)) {
    const probe = probeInterpreter(item.path);
    candidates.push({ ...item, ...probe });
    if (probe.ok) {
      return {
        exe: item.path,
        version: probe.version,
        source: item.source,
        candidates,
        error: null,
      };
    }
  }
  const detail = candidates
    .map((item) => `- ${item.source}（${item.path}）：${item.reason}`)
    .join('\n');
  const hint = process.platform === 'linux'
    ? '请安装 CPython 3.13（Ubuntu/Debian）：\n'
      + '  sudo apt update && sudo apt install -y python3.13 python3.13-venv\n'
      + '发行版仓库无 3.13 时（如 Ubuntu 22.04）可加 deadsnakes PPA：\n'
      + '  sudo add-apt-repository ppa:deadsnakes/ppa && sudo apt update\n'
      + '  sudo apt install -y python3.13 python3.13-venv\n'
      + '也可把便携运行时放到 vendor/python-3.13/bin/python3（必须是 CPython 3.13）。'
    : '请运行 install-offline.bat，或安装 Python 3.13 并确保 .venv / vendor 运行时存在。';
  return {
    exe: null,
    version: null,
    source: null,
    candidates,
    error: `未找到可用的 CPython 3.13 解释器。\n已检查：\n${detail}\n${hint}`,
  };
}

module.exports = { resolveInterpreter, buildCandidates, probeInterpreter };
