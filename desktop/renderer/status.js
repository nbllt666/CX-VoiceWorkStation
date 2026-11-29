'use strict';

const api = window.bootstrap;
const $ = (id) => document.getElementById(id);

/** 更新器是否可用（由主进程 `getState().updater.available` 决定）。 */
let updaterAvailable = false;
let updaterReady = false;
/** 检查更新发现的待下载版本；null=没有可下载版本。 */
let pendingVersion = null;

function text(id, value) {
  const node = $(id);
  if (node) node.textContent = value || '—';
}

/**
 * 写结果行并显式给出可见状态（N-11 / A）：失败原因不得只进 console。
 *
 * @param {string} id 结果行元素 id
 * @param {string} message 面向用户的中文信息（调用方负责拼出 `reason` 原文）
 * @param {'error'|'ok'|undefined} [kind]
 */
function setLine(id, message, kind) {
  const node = $(id);
  if (!node) return;
  node.textContent = message || '—';
  node.classList.remove('hidden', 'error-text', 'ok-text');
  if (kind === 'error') node.classList.add('error-text');
  if (kind === 'ok') node.classList.add('ok-text');
}

/**
 * 把主进程返回的失败对象渲染成可读文本：`前缀 + reason 原文 + code`。
 * reason 可能来自 Electron / 更新器 / 文件系统，原样保留便于用户搜索与支持定位。
 *
 * @param {string} prefix 中文前缀（如「检查更新失败：」）
 * @param {{code?: string, reason?: string}|null} result
 * @returns {string}
 */
function describeFailure(prefix, result) {
  const reason = result && result.reason ? String(result.reason) : '未知原因';
  const code = result && result.code ? `（code=${result.code}）` : '';
  return `${prefix}${reason}${code}`;
}

function updaterLabel(state) {
  const channel = state && state.updater && state.updater.channel
    ? state.updater.channel
    : '—';
  const source = state && state.updater && state.updater.publicKeySource
    ? state.updater.publicKeySource
    : 'none';
  return `更新通道：${channel}；公钥来源：${source}`;
}

/**
 * 应用桌面壳状态里的更新信息（A）：不可用时禁用入口并说明原因，
 * 同时把上次启动的更新自愈结果展示出来（#50 的可读出口）。
 */
function applyDesktopState(state) {
  if (!state) return;
  updaterAvailable = Boolean(state.updater && state.updater.available);
  // GN-004 F11：Updater 总会构造，真正可用还需公钥；无公钥时明确告知，而不是
  // 让用户每次点「检查更新」都收到验签失败。
  const updaterReadyState = Boolean(state.updater && state.updater.ready);
  updaterReady = updaterReadyState;
  const checkButton = $('check-update');
  const downloadButton = $('download-update');
  if (checkButton) checkButton.disabled = !updaterReadyState;
  if (downloadButton) downloadButton.disabled = !updaterReadyState || !pendingVersion;

  const recovery = state.updateRecovery;
  const recoveryText = recovery && recovery.action && recovery.action !== 'noop'
    ? `；上次更新自愈：${recovery.action}${recovery.reason ? `（${recovery.reason}）` : ''}`
    : '';

  if (!updaterAvailable) {
    setLine('update-result', `更新器未初始化，桌面更新入口不可用${recoveryText}`, 'error');
    return;
  }
  if (!updaterReady) {
    setLine(
      'update-result',
      `未配置更新公钥（CXO_VWS_UPDATER_PUBKEY / resources/update-pubkey.pem / config.updater.public_key），`
        + `桌面更新暂不可用${recoveryText}`,
      'error',
    );
    return;
  }
  const resultNode = $('update-result');
  if (!pendingVersion && resultNode && /^尚未检查更新/.test(resultNode.textContent)) {
    setLine('update-result', `${updaterLabel(state)}；点击「检查更新」查询新版本${recoveryText}`);
  }
}

function render(snapshot) {
  if (!snapshot) return;
  document.title = snapshot.state === 'DEAD'
    ? 'CX-VoiceWorkStation · 启动诊断'
    : 'CX-VoiceWorkStation · 启动中';
  const stateNode = $('state');
  stateNode.textContent = snapshot.state;
  stateNode.className = `badge ${snapshot.state}`;
  text('detail', snapshot.detail);
  text('url', snapshot.url);
  text('port', snapshot.port ? String(snapshot.port) : '—');
  text(
    'python',
    snapshot.python ? `${snapshot.python.version}（${snapshot.python.source}）` : '尚未解析',
  );
  text('data-root', snapshot.dataRoot);
  text('log-file', snapshot.logFile);
  text('home', snapshot.desktopHome);

  const errorNode = $('error');
  if (snapshot.lastError) {
    errorNode.textContent = snapshot.lastError;
    errorNode.classList.remove('hidden');
  } else {
    errorNode.classList.add('hidden');
  }

  // GN-004 F12：数据根恢复后不自动跳转，改为在这里启用按钮（用户显式点击才进工作站）
  const dataRootOk = !snapshot.dataRootState || snapshot.dataRootState.ok !== false;
  $('open-ui').disabled = snapshot.state !== 'READY' || !dataRootOk;
}

async function refresh() {
  const snapshot = await api.getStatus();
  render(snapshot);
  if (typeof api.getDesktopState === 'function') {
    try {
      applyDesktopState(await api.getDesktopState());
    } catch (_error) {
      // 读取桌面壳状态失败不影响状态页其余功能
    }
  }
}

api.onStatus(render);

$('open-ui').addEventListener('click', async () => {
  // B-3：主进程会在点击时重探数据根可写性；仍不可写则把原因显示出来，而不是静默无反应。
  try {
    const result = await api.openUi();
    if (result && result.ok === false) {
      setLine('action-feedback', describeFailure('打开工作站界面失败：', result), 'error');
    }
  } catch (error) {
    setLine('action-feedback', `打开工作站界面失败：${error.message}`, 'error');
  }
});

$('restart').addEventListener('click', async () => {
  $('restart').disabled = true;
  try {
    render(await api.restartBackend());
  } finally {
    $('restart').disabled = false;
  }
});

$('open-log').addEventListener('click', () => api.openLogWindow());

$('export').addEventListener('click', async () => {
  const result = await api.exportDiagnostics();
  if (result && result.saved) {
    setLine('action-feedback', `诊断包已导出：${result.path}`);
  } else if (result && result.saved === false) {
    setLine('action-feedback', '已取消导出诊断包');
  }
});

$('open-data').addEventListener('click', async () => {
  try {
    const result = await api.openDir('data');
    if (result && result.ok === false) {
      // N-11：真正的打开失败必须可见（安装目录/权限/无资源管理器会话等原因）。
      setLine('action-feedback', describeFailure('打开数据目录失败：', result), 'error');
    } else if (result && result.path) {
      setLine('action-feedback', `已在资源管理器中打开：${result.path}`);
    }
  } catch (error) {
    setLine('action-feedback', `打开数据目录失败：${error.message}`, 'error');
  }
});

$('quit').addEventListener('click', () => api.quit());

$('check-update').addEventListener('click', async () => {
  const button = $('check-update');
  button.disabled = true;
  pendingVersion = null;
  $('download-update').disabled = true;
  setLine('update-result', '正在检查更新…');
  try {
    const result = await api.checkUpdate();
    if (result && result.ok && result.available) {
      pendingVersion = result.version || null;
      $('download-update').disabled = !pendingVersion;
      setLine(
        'update-result',
        `发现新版本 ${result.version}（通道 ${result.channel || '—'}），可点击「下载更新」`,
        'ok',
      );
    } else if (result && result.ok) {
      setLine('update-result', `已是最新版本（通道 ${result.channel || '—'}）`, 'ok');
    } else {
      // A：失败原因与错误码原样展示，不再只写 console / 日志。
      setLine('update-result', describeFailure('检查更新失败：', result), 'error');
    }
  } catch (error) {
    setLine('update-result', `检查更新失败：${error.message}`, 'error');
  } finally {
    button.disabled = !updaterReady;
  }
});

$('download-update').addEventListener('click', async () => {
  const button = $('download-update');
  button.disabled = true;
  setLine('update-result', `正在下载更新 ${pendingVersion || ''}…`.trim());
  try {
    const result = await api.downloadUpdate();
    if (result && result.ok) {
      setLine('update-result', `更新包已下载并通过校验：${result.path || '（路径未返回）'}`, 'ok');
    } else {
      setLine('update-result', describeFailure('下载更新失败：', result), 'error');
    }
  } catch (error) {
    setLine('update-result', `下载更新失败：${error.message}`, 'error');
  } finally {
    button.disabled = !updaterReady || !pendingVersion;
  }
});

refresh().catch((error) => {
  const node = $('error');
  node.textContent = `无法读取桌面壳状态：${error.message}`;
  node.classList.remove('hidden');
});
