'use strict';

/**
 * CX-VoiceWorkStation Windows 桌面壳（Electron 主进程）。
 *
 * 职责边界（spec §9.1）：单实例 / 托盘 / 开机自启 / 解释器链 / 端口自愈 /
 * uvicorn 子进程生命周期 / 日志轮转与查看 / 诊断导出 / 首启向导。
 * 不写业务逻辑，不导入 workstation 包，不修改 frontend。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  shell,
} = require('electron');

const { loadDesktopConfig, readJson, deepMerge } = require('./lib/config');
const { RotatingLogger } = require('./lib/logger');
const { BackendManager, killProcessTreeSync } = require('./lib/backend');
const { resolveInterpreter } = require('./lib/python');
const { EngineInstaller } = require('./lib/installer');
const { Updater, canonicalJson } = require('./lib/updater');
const { UI_LOAD_MAX_RETRIES, planUiLoadRetry } = require('./lib/ui-load-retry');
const diagnostics = require('./lib/diagnostics');

const APP_NAME = 'CX-VoiceWorkStation';
const projectRoot = process.env.CXO_VWS_ROOT || path.resolve(__dirname, '..');
let config = null;

/**
 * 启动计时（spec: 桌面启动 3 秒内直达主界面）。
 * processStartMs 用 `Date.now() - process.uptime()` 近似 Electron spawn 时刻，
 * 避免把 E2E 侧 electron.launch() 的握手开销计入总耗时。
 */
const PROCESS_START_MS = Date.now() - Math.round(process.uptime() * 1000);
const startupTiming = {
  processStartMs: PROCESS_START_MS,
  navigableAt: null,
  uiLoadedAt: null,
  totalMs: null,
  backendNavigableMs: null,
};

/** 主界面首帧加载失败的重试状态（策略见 lib/ui-load-retry.js）。 */
let pendingUiUrl = null;
let uiLoadAttempts = 0;
let uiLoadFailurePending = false;

let desktopHome = null;
let logger = null;
let backend = null;
let installer = null;
let updater = null;
let instanceId = null;
let tray = null;
let mainWindow = null;
let setupWindow = null;
let logWindow = null;
let quitting = false;
let cleanedUp = false;
let lastBackendState = null;
let envCheckCache = null;

app.setName(APP_NAME);
app.setAppUserModelId('com.cxo.voiceworkstation');

function desktopHomeDir() {
  return process.env.CXO_VWS_DESKTOP_HOME || app.getPath('userData');
}

/** portable 由 electron-builder portable target 注入 PORTABLE_EXECUTABLE_DIR。 */
function isPortable() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
}

/**
 * 数据根：安装版 %APPDATA%/CX-VoiceWorkStation（app.getPath('userData')），
 * portable 用程序目录 data/，开发态沿用 <项目根>/data。
 */
function resolveRuntimeDataRoot() {
  const override = process.env.CXO_VWS_DATA_ROOT;
  if (override) return path.resolve(override);
  if (isPortable()) return path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'data');
  if (app.isPackaged) return app.getPath('userData');
  return path.join(projectRoot, 'data');
}

/**
 * 打包态把后端所有数据路径锚定到数据根：后端 config.json 中的相对路径默认锚定
 * resources/（portable 为临时解压目录），必须改写为绝对路径，否则歌曲/上传/分离/工程会落到程序目录。
 * 用户已有配置优先（deepMerge 的 override 为现有 config.json）。
 */
function applyPackagedDataPaths() {
  if (!app.isPackaged) return null;
  const file = path.join(projectRoot, 'config.json');
  const existing = readJson(file) || {};
  const dataRoot = config.dataRoot;
  const desired = {
    svc: {
      data_root: dataRoot,
      engine_root: config.engineRoot,
      reference_root: path.join(dataRoot, 'voice_refs'),
    },
    music: { songs_dir: path.join(dataRoot, 'songs') },
    audio_upload: { input_dir: path.join(dataRoot, 'input') },
    separation: { separation_dir: path.join(dataRoot, 'separation') },
    projects: { data_dir: path.join(dataRoot, 'projects') },
    voice_library: { data_dir: path.join(dataRoot, 'voice_refs') },
    cover_analysis: { voice_profiles_dir: path.join(dataRoot, 'voice_profiles') },
    sovits_svc: { infer_output_dir: path.join(dataRoot, 'svc-results') },
  };
  const merged = deepMerge(desired, existing);
  if (canonicalJson(merged) === canonicalJson(existing)) return null;
  try {
    fs.writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    logger.info(`已写入打包态数据路径配置：${file}`, 'desktop');
    return file;
  } catch (error) {
    logger.error(`写入打包态配置失败（沿用默认相对路径）：${error.message}`, 'desktop');
    return null;
  }
}

function flagPath() {
  return path.join(desktopHome, 'setup-complete.json');
}

function setupRequired() {
  if (process.env.CXO_VWS_DESKTOP_SKIP_SETUP === '1') return false;
  return !fs.existsSync(flagPath());
}

function loadOrCreateInstanceId() {
  const file = path.join(desktopHome, 'instance-id.txt');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch (_error) {
    // 首次启动
  }
  const generated = crypto.randomUUID();
  try {
    fs.mkdirSync(desktopHome, { recursive: true });
    fs.writeFileSync(file, `${generated}\n`, 'utf8');
  } catch (_error) {
    // 写盘失败时仍使用内存中的 id
  }
  return generated;
}

function applySecurityPolicy() {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\/127\.0\.0\.1:/i.test(url) || /^https?:\/\/localhost:/i.test(url)) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      const allowed = url.startsWith('file://')
        || /^https?:\/\/127\.0\.0\.1:/i.test(url)
        || /^https?:\/\/localhost:/i.test(url);
      if (!allowed) event.preventDefault();
    });
  });
}

function createBrowserWindow(options) {
  return new BrowserWindow({
    show: false,
    backgroundColor: '#0d1117',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
    ...options,
  });
}

/**
 * 记录「主界面可见」时刻：/ui/ 的 did-finish-load 且窗口已显示才算完成。
 * 供启动计时与 E2E 断言使用（spec: ≤3s 直达主界面）。
 *
 * @param {number} [finishedAt] 首帧完成事件的发生时刻；窗口当时已可见则直接采用，
 *   避免把失败页检测（executeJavaScript）的往返开销计入启动耗时。
 */
function markUiLoaded(finishedAt = Date.now()) {
  if (startupTiming.uiLoadedAt) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const record = (atMs = Date.now()) => {
    if (startupTiming.uiLoadedAt) return;
    startupTiming.uiLoadedAt = atMs;
    startupTiming.totalMs = atMs - startupTiming.processStartMs;
    logger.info(
      `主界面首帧完成：自进程启动 ${startupTiming.totalMs}ms`
        + `（后端可导航 ${startupTiming.backendNavigableMs === null ? '未记录' : `${startupTiming.backendNavigableMs}ms`}）`,
      'desktop',
    );
  };
  if (mainWindow.isVisible()) {
    record(finishedAt);
  } else {
    mainWindow.once('show', () => record());
  }
}

function createMainWindow() {
  mainWindow = createBrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: `${APP_NAME} · 启动中`,
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.webContents.on('did-finish-load', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const finishedAt = Date.now();
    const url = mainWindow.webContents.getURL();
    if (!/^https?:\/\/127\.0\.0\.1:\d+\/ui\//i.test(url) && !/^https?:\/\/localhost:\d+\/ui\//i.test(url)) {
      return;
    }
    // 失败后的 Chromium 错误页也会触发 did-finish-load（且 getURL() 可能仍是目标 URL）。
    // 两道判定：刚发生过首帧失败 → 交给 did-fail-load 的重试；页面无应用根节点 → 错误页。
    if (uiLoadFailurePending) return;
    try {
      const hasAppRoot = await mainWindow.webContents.executeJavaScript(
        'Boolean(document.getElementById("root"))',
        true,
      );
      if (!hasAppRoot) return;
    } catch (_error) {
      // 无法确认页面内容时不宣告成功：交给 did-fail-load 或下一次导航处理
      return;
    }
    pendingUiUrl = null;
    uiLoadAttempts = 0;
    uiLoadFailurePending = false;
    markUiLoaded(finishedAt);
  });
  // 端口可导航但首帧抖动（静态资源未就绪等）：有限重试，超限回状态页
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || quitting || !pendingUiUrl) return;
    if (!validatedURL || !validatedURL.startsWith(pendingUiUrl)) return;
    const plan = planUiLoadRetry({
      attempts: uiLoadAttempts,
      maxRetries: UI_LOAD_MAX_RETRIES,
      backendDead: Boolean(backend && backend.state === 'DEAD'),
    });
    if (plan.action === 'status-page') {
      logger.error(
        plan.reason === 'backend-dead'
          ? `主界面加载失败（后端已熔断）：${errorDescription || errorCode}；回退启动状态页`
          : `主界面加载失败（已重试 ${plan.attempts} 次）：${errorDescription || errorCode}；回退启动状态页`,
        'desktop',
      );
      pendingUiUrl = null;
      uiLoadFailurePending = false;
      loadStatusPage();
      return;
    }
    uiLoadAttempts = plan.attempts;
    uiLoadFailurePending = true;
    logger.info(
      `主界面加载失败（${errorDescription || errorCode}），${plan.delayMs}ms 后第 ${plan.attempts} 次重试`,
      'desktop',
    );
    setTimeout(() => {
      if (!pendingUiUrl || quitting || !mainWindow || mainWindow.isDestroyed()) return;
      uiLoadFailurePending = false;
      mainWindow.loadURL(pendingUiUrl);
    }, plan.delayMs);
  });
  mainWindow.once('ready-to-show', () => {
    if (!setupRequired() || !setupWindow) mainWindow.show();
  });
  mainWindow.on('close', (event) => {
    if (quitting || !config.tray) return;
    event.preventDefault();
    mainWindow.hide();
    logger.info('窗口已隐藏到托盘', 'desktop');
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createSetupWindow() {
  setupWindow = createBrowserWindow({
    width: 1060,
    height: 820,
    minWidth: 900,
    minHeight: 700,
    title: `${APP_NAME} · 首次启动向导`,
  });
  setupWindow.loadFile(path.join(__dirname, 'renderer', 'setup.html'));
  setupWindow.once('ready-to-show', () => setupWindow.show());
  setupWindow.on('closed', () => {
    setupWindow = null;
    if (!quitting && setupRequired()) {
      quitApp();
    }
  });
}

function openLogWindow() {
  if (logWindow && !logWindow.isDestroyed()) {
    logWindow.show();
    logWindow.focus();
    return;
  }
  logWindow = createBrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 720,
    minHeight: 480,
    title: `${APP_NAME} · 日志`,
  });
  logWindow.loadFile(path.join(__dirname, 'renderer', 'log.html'));
  logWindow.once('ready-to-show', () => logWindow.show());
  logWindow.on('closed', () => {
    logWindow = null;
  });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function loadStatusPage() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.webContents.getURL();
  if (!current.startsWith('file://')) {
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  }
}

/**
 * 导航到工作站界面（/ui/）。后端「端口可导航」或 READY 都走这里：
 * 首启向导未完成时保持状态页，避免把向导挡在后面。
 */
function navigateToUi(url) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (setupRequired() && setupWindow) return false;
  const current = mainWindow.webContents.getURL();
  if (current.startsWith(url)) return true;
  pendingUiUrl = url;
  uiLoadAttempts = 0;
  uiLoadFailurePending = false;
  mainWindow.loadURL(url);
  return true;
}

/**
 * 后端端口可导航（GET /ui/ 200）：立即加载主界面，不等 /health READY。
 */
function handleNavigable(payload) {
  if (quitting) return;
  if (startupTiming.navigableAt === null) {
    startupTiming.navigableAt = Date.now();
    startupTiming.backendNavigableMs = startupTiming.navigableAt - startupTiming.processStartMs;
  }
  logger.info(
    `端口可导航，立即加载主界面（自进程启动 ${startupTiming.backendNavigableMs}ms）：${payload.url}`,
    'desktop',
  );
  navigateToUi(payload.url);
}

function broadcastStatus(snapshot) {
  for (const win of [mainWindow, setupWindow, logWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('bootstrap:status', snapshot);
    }
  }
}

function updateTray(snapshot) {
  if (!tray) return;
  const state = snapshot ? snapshot.state : 'STARTING';
  const port = snapshot && snapshot.port ? `:${snapshot.port}` : '';
  tray.setToolTip(`${APP_NAME} · ${state}${port}`);
  const autostart = Boolean(app.getLoginItemSettings().openAtLogin);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `状态：${state}${port}`, enabled: false },
    { type: 'separator' },
    { label: '显示主窗口', click: showMainWindow },
    { label: '打开工作站界面', click: openUi },
    { label: '查看日志', click: openLogWindow },
    { label: '导出诊断包…', click: exportDiagnosticsInteractive },
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: autostart,
      click: (item) => setAutostart(Boolean(item.checked)),
    },
    { type: 'separator' },
    { label: `版本 ${app.getVersion()}`, enabled: false },
    { label: '退出', click: quitApp },
  ]));
}

function createTray() {
  if (!config.tray) return;
  let image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.ico'));
  if (image.isEmpty()) image = nativeImage.createEmpty();
  tray = new Tray(image);
  tray.on('click', showMainWindow);
  updateTray(backend ? backend.snapshot() : null);
}

function openUi() {
  if (backend && backend.port && (backend.state === 'READY' || backend.navigable)) {
    const url = `http://127.0.0.1:${backend.port}/ui/`;
    if (mainWindow && !mainWindow.isDestroyed()) {
      showMainWindow();
      navigateToUi(url);
    } else {
      shell.openExternal(url);
    }
    return { ok: true, url };
  }
  showMainWindow();
  loadStatusPage();
  return { ok: false, reason: '后端尚未就绪' };
}

function handleState(snapshot) {
  if (quitting) return;
  const previous = lastBackendState;
  lastBackendState = snapshot.state;
  broadcastStatus(snapshot);
  updateTray(snapshot);

  if (snapshot.state === 'READY' && mainWindow && !mainWindow.isDestroyed()) {
    const url = `http://127.0.0.1:${snapshot.port}/ui/`;
    if (setupRequired() && setupWindow) return;
    const current = mainWindow.webContents.getURL();
    if (current.startsWith(url)) {
      if (previous && previous !== 'READY') mainWindow.webContents.reload();
    } else {
      navigateToUi(url);
    }
  }

  if (snapshot.state === 'DEAD') {
    pendingUiUrl = null;
    showMainWindow();
    loadStatusPage();
  }
}

function handleFatal(snapshot) {
  showMainWindow();
  loadStatusPage();
  logger.error(`后端进入 DEAD：${snapshot.lastError || snapshot.detail}`, 'desktop');
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
  }
  if (!app.isPackaged) return;
  dialog.showMessageBox(mainWindow || undefined, {
    type: 'error',
    title: `${APP_NAME} 启动失败`,
    message: '后端服务无法启动',
    detail: `${snapshot.lastError || snapshot.detail}\n\n可在托盘菜单中查看日志或导出诊断包。`,
    buttons: ['查看日志', '关闭'],
    defaultId: 0,
    cancelId: 1,
  }).then((result) => {
    if (result.response === 0) openLogWindow();
  }).catch(() => {});
}

function setAutostart(enabled) {
  const settings = {
    openAtLogin: Boolean(enabled),
    path: process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
  };
  app.setLoginItemSettings(settings);
  const actual = Boolean(app.getLoginItemSettings().openAtLogin);
  logger.info(`开机自启 ${actual ? '已开启' : '已关闭'}`, 'desktop');
  updateTray(backend ? backend.snapshot() : null);
  return { enabled: actual };
}

async function exportDiagnosticsInteractive() {
  const defaultPath = path.join(desktopHome, diagnostics.diagnosticsFileName());
  const result = await dialog.showSaveDialog(mainWindow || undefined, {
    title: '导出诊断包',
    defaultPath,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { saved: false };
  return exportDiagnosticsTo(result.filePath);
}

async function exportDiagnosticsTo(filePath) {
  if (!envCheckCache) {
    envCheckCache = await diagnostics.runEnvironmentCheck({ projectRoot, config });
  }
  const payload = diagnostics.buildDiagnostics({
    app,
    backend,
    config,
    envCheck: envCheckCache,
    logger,
    desktopHome,
    projectRoot,
  });
  diagnostics.writeDiagnostics(filePath, payload);
  logger.info(`诊断包已导出：${filePath}`, 'desktop');
  return { saved: true, path: filePath };
}

function quitApp() {
  quitting = true;
  app.quit();
}

async function shutdown() {
  if (cleanedUp) return;
  cleanedUp = true;
  try {
    if (installer) installer.cancel();
  } catch (_error) {
    // 忽略
  }
  if (backend) {
    await backend.stop();
  }
  logger.info('桌面壳已退出', 'desktop');
}

function registerIpc() {
  ipcMain.handle('bootstrap:status', () => backend.snapshot());

  ipcMain.handle('bootstrap:env-check', async () => {
    envCheckCache = await diagnostics.runEnvironmentCheck({ projectRoot, config });
    return envCheckCache;
  });

  ipcMain.handle('bootstrap:install-engine', (event, options = {}) => {
    if (!installer) throw new Error('安装器未初始化');
    const pythonInfo = backend.python && backend.python.exe
      ? backend.python
      : resolveInterpreter(projectRoot);
    if (!pythonInfo.exe) {
      return { started: false, error: pythonInfo.error };
    }
    installer.pythonExe = pythonInfo.exe;
    installer.removeAllListeners('event');
    installer.on('event', (payload) => {
      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send('bootstrap:install-event', payload);
      }
    });
    try {
      return installer.start({
        engine: options.engine,
        mirror: options.mirror || 'hf',
        device: options.device || 'auto',
        cacheDir: options.cacheDir || null,
      });
    } catch (error) {
      return { started: false, error: error.message };
    }
  });

  ipcMain.handle('bootstrap:cancel-install', () => (installer ? installer.cancel() : { cancelled: false }));

  ipcMain.handle('bootstrap:log-tail', (_event, lines) => ({
    path: logger.filePath,
    lines: logger.tail(Number(lines) || 2000),
  }));

  ipcMain.handle('bootstrap:export-diagnostics', () => exportDiagnosticsInteractive());

  ipcMain.handle('bootstrap:restart-backend', async () => {
    await backend.restart();
    return backend.snapshot();
  });

  ipcMain.handle('bootstrap:quit', () => {
    quitApp();
    return { quitting: true };
  });

  ipcMain.handle('bootstrap:open-dir', (_event, which) => {
    const targets = {
      data: config.dataRoot,
      engines: config.engineRoot,
      project: projectRoot,
      logs: logger.dir,
    };
    const target = targets[which] || targets.data;
    if (!target) return { ok: false, reason: '未知目录' };
    try {
      fs.mkdirSync(target, { recursive: true });
    } catch (_error) {
      // 目录可能不可创建
    }
    return { ok: true, path: target };
  });

  ipcMain.handle('bootstrap:open-log-window', () => {
    openLogWindow();
    return { ok: true };
  });

  ipcMain.handle('bootstrap:open-ui', () => openUi());

  ipcMain.handle('bootstrap:check-update', async () => {
    if (!updater) return { ok: false, code: 'UPDATER_UNAVAILABLE', reason: '更新器未初始化' };
    try {
      const result = await updater.check();
      if (result.ok && result.available) {
        logger.info(`发现新版本 ${result.version}（${result.channel}）`, 'updater');
      } else if (!result.ok) {
        logger.error(`检查更新失败：${result.reason}`, 'updater');
      }
      return result;
    } catch (error) {
      logger.error(`检查更新异常：${error.message}`, 'updater');
      return { ok: false, code: 'CHECK_FAILED', reason: error.message };
    }
  });

  ipcMain.handle('bootstrap:download-update', async () => {
    if (!updater) return { ok: false, code: 'UPDATER_UNAVAILABLE', reason: '更新器未初始化' };
    try {
      const result = await updater.download();
      if (result.ok) {
        logger.info(`更新包已下载并通过校验：${result.path}`, 'updater');
      } else {
        logger.error(`更新包下载/校验失败：${result.reason}`, 'updater');
      }
      return result;
    } catch (error) {
      logger.error(`更新包下载异常：${error.message}`, 'updater');
      return { ok: false, code: 'DOWNLOAD_FAILED', reason: error.message };
    }
  });

  ipcMain.handle('bootstrap:get-autostart', () => ({
    enabled: Boolean(app.getLoginItemSettings().openAtLogin),
  }));

  ipcMain.handle('bootstrap:set-autostart', (_event, enabled) => setAutostart(enabled));

  ipcMain.handle('bootstrap:complete-setup', (_event, payload = {}) => {
    try {
      fs.mkdirSync(desktopHome, { recursive: true });
      fs.writeFileSync(
        flagPath(),
        `${JSON.stringify({ ...payload, completedAt: new Date().toISOString() }, null, 2)}\n`,
        'utf8',
      );
    } catch (error) {
      logger.error(`写入首启标记失败：${error.message}`, 'desktop');
    }
    if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close();
    showMainWindow();
    if (backend.port && (backend.state === 'READY' || backend.navigable)) {
      navigateToUi(`http://127.0.0.1:${backend.port}/ui/`);
    }
    return { ok: true };
  });
}

async function bootstrap() {
  desktopHome = desktopHomeDir();
  fs.mkdirSync(desktopHome, { recursive: true });
  const dataRoot = resolveRuntimeDataRoot();
  const packagedEngineRoot = app.isPackaged && !process.env.CXO_VWS_ENGINE_ROOT
    ? path.join(dataRoot, 'engines')
    : undefined;
  const configOptions = { dataRoot, engineRoot: packagedEngineRoot };
  config = loadDesktopConfig(projectRoot, configOptions);
  logger = new RotatingLogger(path.join(desktopHome, 'logs'));
  logger.info(`启动 ${APP_NAME} 桌面壳 v${app.getVersion()}（Electron ${process.versions.electron}）`, 'desktop');
  logger.info(`项目根：${projectRoot}；桌面数据目录：${desktopHome}`, 'desktop');
  logger.info(`数据根：${config.dataRoot}（${isPortable() ? 'portable' : app.isPackaged ? '安装版' : '开发态'}）`, 'desktop');
  if (applyPackagedDataPaths()) {
    config = loadDesktopConfig(projectRoot, configOptions);
  }

  instanceId = loadOrCreateInstanceId();
  backend = new BackendManager({
    projectRoot,
    desktopHome,
    config,
    logger,
    instanceId,
  });
  installer = new EngineInstaller({
    projectRoot,
    pythonExe: 'python',
    scriptPath: config.installerScript,
    logger,
  });

  updater = new Updater({
    appDir: path.dirname(process.resourcesPath || projectRoot),
    appVersion: app.getVersion(),
    channel: config.updater.channel,
    feedUrl: config.updater.feed_url,
    publicKey: config.updater.public_key,
    configPath: path.join(projectRoot, 'config.json'),
    backupRoot: path.join(desktopHome, 'updates', 'backups'),
    preserve: isPortable() ? ['data'] : [],
    logger,
  });

  backend.on('state', handleState);
  backend.on('navigable', handleNavigable);
  backend.on('fatal', handleFatal);

  applySecurityPolicy();
  registerIpc();
  Menu.setApplicationMenu(null);

  createMainWindow();
  if (setupRequired()) createSetupWindow();
  createTray();

  globalThis.__CX_DESKTOP__ = {
    getState: () => ({
      ...backend.snapshot(),
      projectRoot,
      desktopHome,
      logFile: logger.filePath,
      dataRoot: config.dataRoot,
      engineRoot: config.engineRoot,
      timing: { ...startupTiming },
    }),
    getConfig: () => ({ projectRoot, desktopHome, portRange: config.portRange }),
    stopBackend: () => backend.stop(),
  };

  process.on('exit', () => {
    if (backend && backend.pid) killProcessTreeSync(backend.pid);
  });

  await backend.start();
  if (backend.state === 'READY') {
    mainWindow.show();
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('before-quit', (event) => {
    if (cleanedUp) return;
    event.preventDefault();
    quitting = true;
    shutdown().finally(() => {
      app.exit(0);
    });
  });

  app.on('window-all-closed', () => {
    if (quitting || !config || !config.tray) app.quit();
  });

  app.whenReady().then(bootstrap).catch((error) => {
    // 启动期异常必须可读，且不得静默退出
    const message = error && error.stack ? error.stack : String(error);
    if (logger) logger.error(`桌面壳启动失败：${message}`, 'desktop');
    dialog.showErrorBox(`${APP_NAME} 启动失败`, message);
    app.exit(1);
  });
}
