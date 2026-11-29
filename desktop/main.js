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
const { fileURLToPath } = require('url');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
} = require('electron');

const { loadDesktopConfig, readJson, deepMerge } = require('./lib/config');
const { RotatingLogger } = require('./lib/logger');
const { BackendManager, killProcessTreeSync } = require('./lib/backend');
const { resolveInterpreter } = require('./lib/python');
const { EngineInstaller } = require('./lib/installer');
const {
  Updater,
  canonicalJson,
  recoverInterruptedApply,
  resolveUpdaterConfigPath,
  resolveUpdaterPublicKey,
  summarizeRecovery,
} = require('./lib/updater');
const { UI_LOAD_MAX_RETRIES, planUiLoadRetry } = require('./lib/ui-load-retry');
const diagnostics = require('./lib/diagnostics');

const APP_NAME = 'CX-VoiceWorkStation';
const projectRoot = process.env.CXO_VWS_ROOT || path.resolve(__dirname, '..');
let config = null;

/** 本地渲染层目录：只有该目录下的 `file://` 文档被视为可信渲染层（P1 #47）。 */
const RENDERER_DIR = path.join(__dirname, 'renderer');

/**
 * 后端 `/ui/` 的 CSP（P1 #47）。
 *
 * 基线为审查报告给定策略；相对基线仅追加 `blob:`（script-src / worker-src），原因与实测证据见
 * `.trae/documents/20261128_模块5_桌面主进程权限收紧.md` 第二章「CSP 取舍」：
 * Electron 33 实测 `script-src 'self'` 会封杀 Tone.js 的 blob Worker 与 AudioWorklet，
 * 直接打断音频预览与走带。**未放宽 `unsafe-eval`，也未给 script-src 加 `unsafe-inline`**。
 */
const UI_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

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
/** 打包态用户配置路径（null=不注入；''=后端跳过用户配置），供 BackendManager spawn 使用。 */
let userConfigPath = null;
/** 数据根可写性探针结果：{ok, path, code?, reason?}。 */
let dataRootState = null;
/** 数据根不可写的抑制告警是否已写过（避免自动导航反复打日志）。 */
let dataRootNavigateWarned = false;
/** B-3：数据根不可写时的定时重探句柄（仅在不 ok 时注册，恢复后清除）。 */
let dataRootRetryTimer = null;
/** B-3：连续重探失败次数（用于抑制日志刷屏）。 */
let dataRootProbeAttempts = 0;
/** B-3：数据根重探间隔（毫秒）。 */
const DATA_ROOT_RETRY_MS = 15000;
/** #50：更新中断自愈摘要 `{recovered, action, reason}`，经 `getState().updateRecovery` 暴露。 */
let updateRecovery = null;
/** A：公钥最终来源（env / file / config / none），进 `getState().updater` 便于排查。 */
let updaterPublicKeySource = 'none';
// GN-004 F11：`available` 恒 true（Updater 总会构造），真正可用还需公钥；
// 无公钥时状态页应提示「未配置更新公钥」而不是每次点都失败。
let updaterReady = false;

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
 * 用户已有配置优先（deepMerge 的 override 为现有用户配置）。
 *
 * P1 #65：用户配置写到 `app.getPath('userData')/config.json`（实现取 desktopHome，E2E 用
 * `CXO_VWS_DESKTOP_HOME` 覆盖时同样隔离），不再写安装目录下的 `resources/config.json`
 * （通常无写权限，且升级会整体覆盖）。后端经 `CXO_VWS_USER_CONFIG` 读取该文件。
 * 旧版本产物 `resources/config.json` 仅作为迁移基线读取，不再写入。
 *
 * @returns {{ok: boolean, path: string|null, code?: string, migrated?: boolean, reason?: string}}
 */
function applyPackagedDataPaths() {
  if (!app.isPackaged) return { ok: true, path: null, migrated: false };
  const targetFile = path.join(desktopHome, 'config.json');
  const legacyFile = path.join(projectRoot, 'config.json');
  const existing = readJson(targetFile) || {};
  const hasExisting = Object.keys(existing).length > 0;
  const legacy = hasExisting ? {} : (readJson(legacyFile) || {});
  const baseline = hasExisting ? existing : legacy;
  const migrated = !hasExisting && Object.keys(legacy).length > 0;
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
  const merged = deepMerge(desired, baseline);
  if (hasExisting && canonicalJson(merged) === canonicalJson(existing)) {
    return { ok: true, path: targetFile, migrated: false };
  }
  try {
    fs.mkdirSync(desktopHome, { recursive: true });
    fs.writeFileSync(targetFile, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  } catch (error) {
    // 不再静默回退相对路径：显式上报，并退化为「仅用 CXO_VWS_DATA_ROOT 锚定数据根」。
    logger.error(
      `用户配置不可写（${targetFile}）：${error.message}；`
        + '已退化为仅通过 CXO_VWS_DATA_ROOT 锚定数据根，本次启动不写入用户配置。'
        + '请检查 %APPDATA% 目录权限或磁盘空间后重启。',
      'desktop',
    );
    return { ok: false, code: 'CONFIG_UNWRITABLE', path: null, reason: error.message };
  }
  if (migrated) {
    logger.info(`已从旧版 ${legacyFile} 迁移用户配置基线到：${targetFile}`, 'desktop');
  }
  logger.info(`已写入打包态数据路径配置：${targetFile}`, 'desktop');
  return { ok: true, path: targetFile, migrated };
}

/**
 * 数据根可写性探针（P1 #65 第 4 点）：写临时文件再删除。
 * 失败时给出中文可操作提示，并抑制「自动导航到 /ui/」，让状态页/日志页可读该行；
 * 手动「打开工作站界面」仍可用，避免把应用卡死在空白窗口。
 *
 * @param {{logFailure?: boolean}} [options] logFailure=false 时失败只返回结果不打日志
 *   （B-3 定时重探避免每 15s 刷一条同样的 ERROR，由调用方按次数决定）。
 */
function verifyDataRootWritable(options = {}) {
  const logFailure = options.logFailure !== false;
  const dir = config.dataRoot;
  const probe = path.join(dir, `.write-probe-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return { ok: true, path: dir };
  } catch (error) {
    try {
      if (fs.existsSync(probe)) fs.unlinkSync(probe);
    } catch (_error) {
      // 清理失败不影响判定
    }
    if (logFailure) {
      logger.error(
        `数据根不可写：${dir}（${error.message}）。请任选其一处理后重启：`
          + '① 以有写权限的账户运行；② 为该目录授予当前用户写权限；'
          + '③ 设置环境变量 CXO_VWS_DATA_ROOT 指向可写目录。'
          + '在此之前歌曲/上传/工程数据将无法保存，已停留在启动状态页（可点「打开工作站界面」继续只读浏览）。',
        'desktop',
      );
    }
    return { ok: false, code: 'DATA_ROOT_UNWRITABLE', path: dir, reason: error.message };
  }
}

/** B-3：停止数据根定时重探。 */
function clearDataRootRetry() {
  if (!dataRootRetryTimer) return;
  clearInterval(dataRootRetryTimer);
  dataRootRetryTimer = null;
}

/**
 * B-3：仅在不 ok 时注册 15s 定时重探；成功后由 `retryDataRootWritable()` 清除。
 * `unref()` 保证定时器不会阻止进程退出。
 */
function ensureDataRootRetry() {
  if (dataRootRetryTimer) return;
  dataRootRetryTimer = setInterval(() => {
    if (!dataRootState || dataRootState.ok) {
      clearDataRootRetry();
      return;
    }
    // GN-004 F12：恢复后只广播状态（状态页会启用「打开工作站界面」），
    // 不再自动导航——避免用户正在读状态页/日志页或填首启向导时被强行切走。
    if (retryDataRootWritable('定时重探').ok) {
      logger.info('数据根已恢复可写；请点击状态页「打开工作站界面」继续', 'desktop');
    }
  }, DATA_ROOT_RETRY_MS);
  if (dataRootRetryTimer && typeof dataRootRetryTimer.unref === 'function') {
    dataRootRetryTimer.unref();
  }
}

/**
 * B-3：重探数据根可写性。启动时的一次性判定会把「瞬时不可写」误判为永久不可用，
 * 导致 `navigateToUi()` 永久抑制自动导航；这里在用户动作/定时器触发时重新判定。
 *
 * 变 ok：清抑制标志、停定时器、广播一次状态并返回 ok（由调用方放行 openUi）。
 * 仍不 ok：按次数降噪记 ERROR，保持抑制。
 *
 * @param {string} source 触发来源（中文，写入日志便于定位）
 * @returns {{ok: boolean, path: string, code?: string, reason?: string}}
 */
function retryDataRootWritable(source) {
  const next = verifyDataRootWritable({ logFailure: false });
  dataRootState = next;
  if (next.ok) {
    dataRootProbeAttempts = 0;
    dataRootNavigateWarned = false;
    clearDataRootRetry();
    logger.info(
      `数据根已恢复可写（触发：${source}）：${next.path}；解除「停留在启动状态页」抑制，恢复自动导航`,
      'desktop',
    );
    broadcastStatus({
      ...(backend ? backend.snapshot() : {}),
      dataRootState: { ...next },
    });
    return next;
  }
  dataRootProbeAttempts += 1;
  if (dataRootProbeAttempts <= 2 || dataRootProbeAttempts % 20 === 0) {
    logger.error(
      `数据根仍不可写（触发：${source}，第 ${dataRootProbeAttempts} 次重探）：`
        + `${next.path}（${next.reason}）；继续停留在启动状态页`,
      'desktop',
    );
  }
  return next;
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

/** `file://` URL → 本地绝对路径；非法 URL 返回 null。query/hash 先剥离，避免干扰路径比较。 */
function toLocalPath(url) {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return fileURLToPath(parsed);
  } catch (_error) {
    return null;
  }
}

/** 路径是否位于目录之内（Windows 下大小写不敏感；前缀后必须紧跟分隔符，避免 renderer-evil）。 */
function isInsideDir(candidate, dir) {
  if (!candidate) return false;
  const normalize = (value) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const base = normalize(dir);
  const target = normalize(candidate);
  if (target === base) return true;
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  return target.startsWith(prefix);
}

/**
 * IPC 发送方校验（P1 #47）：仅接受 `renderer/` 目录下的本地 `file://` 文档。
 * `/ui/` 等网络源页面即使被加载进同一窗口，也拿不到特权通道。
 */
function isTrustedRenderer(event) {
  const frame = event && event.senderFrame;
  if (!frame || typeof frame.url !== 'string') return false;
  if (!frame.url.startsWith('file://')) return false;
  return isInsideDir(toLocalPath(frame.url), RENDERER_DIR);
}

/**
 * 统一的特权 IPC 注册入口：不可信来源直接拒绝（返回 `{ok:false, code:'UNTRUSTED_SENDER'}`），
 * 原 handler 逻辑不执行，并记录来源 url 便于排查。
 */
function handleTrusted(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedRenderer(event)) {
      const senderUrl = (event && event.senderFrame && event.senderFrame.url) || '未知来源';
      logger.error(`拒绝 IPC「${channel}」：发送方不在可信渲染层（${senderUrl}）`, 'desktop');
      return { ok: false, code: 'UNTRUSTED_SENDER' };
    }
    return handler(event, ...args);
  });
}

/** 当前后端 origin（`http://127.0.0.1:<port>`）；未分配端口时返回 null。 */
function backendOrigin() {
  if (!backend || !backend.port) return null;
  return `http://127.0.0.1:${backend.port}`;
}

/** 是否来自后端 origin（含端口范围内的重启/复用实例），用于 CSP 注入判定。 */
function isBackendOriginUrl(url) {
  if (typeof url !== 'string') return false;
  const match = url.match(/^http:\/\/(127\.0\.0\.1|localhost):(\d+)(?:\/|$)/i);
  if (!match) return false;
  const port = Number(match[2]);
  if (!config) return Boolean(backend && port === backend.port);
  return port >= config.portRange.start && port <= config.portRange.end;
}

/** 后端 `/ui/` HTML 响应注入 CSP（不触碰静态资源响应）。 */
function installContentSecurityPolicy() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders || {}) };
    const isDocument = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    if (isDocument && isBackendOriginUrl(details.url)) {
      for (const key of Object.keys(responseHeaders)) {
        if (key.toLowerCase() === 'content-security-policy') delete responseHeaders[key];
      }
      responseHeaders['Content-Security-Policy'] = [UI_CONTENT_SECURITY_POLICY];
    }
    callback({ responseHeaders });
  });
}

/**
 * 权限一律拒绝（P1 #47）：本应用不需要摄像头/麦克风/定位/通知/剪贴板读取等任何 Web 权限。
 * 注意：`media` 权限只影响 WebRTC 采集（getUserMedia），不影响 `<audio>`/`<video>` 播放，
 * 因此统一拒绝不会影响成品试听与本地预览。
 */
function installPermissionPolicy() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const source = (details && details.requestingUrl)
      || (webContents && typeof webContents.getURL === 'function' ? webContents.getURL() : '未知来源');
    logger.info(`拒绝 Web 权限请求：${permission}（来源 ${source}）`, 'desktop');
    callback(false);
  });
  ses.setPermissionCheckHandler((webContents, permission) => {
    logger.info(`拒绝 Web 权限检查：${permission}`, 'desktop');
    return false;
  });
}

function applySecurityPolicy() {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      // 新窗口一律 deny；仅把 http/https 外链交给系统浏览器。
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url);
      } else {
        logger.error(`已拒绝打开窗口：${url}`, 'desktop');
      }
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      const isLocalRenderer = url.startsWith('file://')
        && isInsideDir(toLocalPath(url), RENDERER_DIR);
      let isBackendPage = false;
      if (!isLocalRenderer) {
        const origin = backendOrigin();
        // 仅放行当前后端 origin 前缀（下含 /ui/ 及其静态资源与查询参数）。
        isBackendPage = Boolean(origin) && url.startsWith(`${origin}/`);
      }
      if (isLocalRenderer || isBackendPage) return;
      event.preventDefault();
      logger.error(`已阻止导航：${url}`, 'desktop');
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    });
  });
  installPermissionPolicy();
  installContentSecurityPolicy();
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
 * 数据根不可写时抑制「自动」导航（停在状态页让用户读日志），手动入口不受限。
 *
 * @param {string} url
 * @param {{manual?: boolean}} [options] manual=true 表示由用户显式点击触发
 */
function navigateToUi(url, options = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (setupRequired() && setupWindow) return false;
  if (dataRootState && !dataRootState.ok && !options.manual) {
    if (!dataRootNavigateWarned) {
      dataRootNavigateWarned = true;
      logger.error(
        `数据根不可写，已停留在启动状态页（不自动进入工作站界面）：${dataRootState.path}`,
        'desktop',
      );
    }
    return false;
  }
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
      // 用户显式触发：数据根不可写时仍允许进入（只读浏览），但保留阻断日志。
      navigateToUi(url, { manual: true });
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
  handleTrusted('bootstrap:status', () => backend.snapshot());

  handleTrusted('bootstrap:env-check', async () => {
    envCheckCache = await diagnostics.runEnvironmentCheck({ projectRoot, config });
    return envCheckCache;
  });

  handleTrusted('bootstrap:install-engine', (event, options = {}) => {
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

  handleTrusted('bootstrap:cancel-install', () => (installer ? installer.cancel() : { cancelled: false }));

  handleTrusted('bootstrap:log-tail', (_event, lines) => ({
    path: logger.filePath,
    lines: logger.tail(Number(lines) || 2000),
  }));

  handleTrusted('bootstrap:export-diagnostics', () => exportDiagnosticsInteractive());

  handleTrusted('bootstrap:restart-backend', async () => {
    await backend.restart();
    return backend.snapshot();
  });

  handleTrusted('bootstrap:quit', () => {
    quitApp();
    return { quitting: true };
  });

  handleTrusted('bootstrap:open-dir', async (_event, which) => {
    const targets = {
      data: config.dataRoot,
      engines: config.engineRoot,
      project: projectRoot,
      logs: logger.dir,
    };
    const target = targets[which] || targets.data;
    if (!target) return { ok: false, code: 'UNKNOWN_DIR', reason: '未知目录' };
    try {
      fs.mkdirSync(target, { recursive: true });
    } catch (_error) {
      // 目录可能不可创建；真正的失败原因交给 shell.openPath 回报
    }
    try {
      // N-11：Electron 的 shell.openPath 失败时返回错误字符串（成功返回空串），不抛异常。
      const failure = await shell.openPath(target);
      if (failure) {
        logger.error(`打开目录失败：${target}（${failure}）`, 'desktop');
        return { ok: false, code: 'OPEN_DIR_FAILED', reason: failure, path: target };
      }
    } catch (error) {
      logger.error(`打开目录异常：${target}（${error.message}）`, 'desktop');
      return { ok: false, code: 'OPEN_DIR_FAILED', reason: error.message, path: target };
    }
    return { ok: true, path: target };
  });

  handleTrusted('bootstrap:open-log-window', () => {
    openLogWindow();
    return { ok: true };
  });

  handleTrusted('bootstrap:open-ui', () => {
    // B-3：启动期一次性判定的数据根状态可能是瞬时失败（杀毒/同步盘占用、权限刚授予）。
    // 用户显式点「打开工作站界面」时重探一次：变 ok 即解除抑制并正常导航，仍不可写则把原因交回渲染层。
    if (dataRootState && !dataRootState.ok) {
      const probe = retryDataRootWritable('手动打开工作站界面');
      if (!probe.ok) {
        return {
          ok: false,
          code: probe.code || 'DATA_ROOT_UNWRITABLE',
          reason: probe.reason,
          path: probe.path,
        };
      }
    }
    return openUi();
  });

  handleTrusted('bootstrap:desktop-state', () => desktopState());

  handleTrusted('bootstrap:check-update', async () => {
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

  handleTrusted('bootstrap:download-update', async () => {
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

  handleTrusted('bootstrap:get-autostart', () => ({
    enabled: Boolean(app.getLoginItemSettings().openAtLogin),
  }));

  handleTrusted('bootstrap:set-autostart', (_event, enabled) => setAutostart(enabled));

  handleTrusted('bootstrap:complete-setup', (_event, payload = {}) => {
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
      // 向导刚完成，属于用户显式推进：允许进入工作站界面。
      navigateToUi(`http://127.0.0.1:${backend.port}/ui/`, { manual: true });
    }
    return { ok: true };
  });
}

/**
 * 桌面壳自身状态快照。同时供：
 * - E2E `globalThis.__CX_DESKTOP__.getState()`；
 * - 状态页 IPC `bootstrap:desktop-state`（渲染层据此判断是否显示更新按钮）。
 *
 * @returns {object}
 */
function desktopState() {
  return {
    ...(backend ? backend.snapshot() : { state: 'STARTING' }),
    projectRoot,
    desktopHome,
    logFile: logger ? logger.filePath : null,
    dataRoot: config ? config.dataRoot : null,
    engineRoot: config ? config.engineRoot : null,
    userConfigPath,
    dataRootState: dataRootState ? { ...dataRootState } : null,
    // #50：更新中断自愈摘要，便于用户/支持人员确认「上次更新是否被打断」。
    updateRecovery: updateRecovery ? { ...updateRecovery } : null,
    // A：状态页据此决定是否显示「检查更新 / 下载更新」。
    updater: {
      available: Boolean(updater),
      ready: updaterReady,
      channel: config && config.updater ? config.updater.channel : null,
      publicKeySource: updaterPublicKeySource,
    },
    timing: { ...startupTiming },
  };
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
  // P1 #65：打包态用户配置落 userData/config.json，并经 CXO_VWS_USER_CONFIG 交给后端；
  // 写失败时退化为「仅 CXO_VWS_DATA_ROOT 锚定数据根 + 后端跳过用户配置」。
  const packagedConfig = applyPackagedDataPaths();
  if (packagedConfig.ok) {
    userConfigPath = packagedConfig.path;
    if (packagedConfig.path) config = loadDesktopConfig(projectRoot, configOptions);
  } else {
    userConfigPath = '';
    logger.error(
      `用户配置不可写（code=${packagedConfig.code}）；本次启动跳过用户配置写入，`
        + `仅用环境变量 CXO_VWS_DATA_ROOT 锚定数据根（${config.dataRoot}）。`,
      'desktop',
    );
  }
  dataRootState = verifyDataRootWritable();
  // B-3：启动即不可写时注册 15s 定时重探，避免用户必须手动点「打开工作站界面」才能重试。
  if (!dataRootState.ok) ensureDataRootRetry();

  instanceId = loadOrCreateInstanceId();
  backend = new BackendManager({
    projectRoot,
    desktopHome,
    config,
    logger,
    instanceId,
    userConfigPath,
  });
  installer = new EngineInstaller({
    projectRoot,
    pythonExe: 'python',
    scriptPath: config.installerScript,
    logger,
  });

  // #50 / N-10 / A：更新器初始化与自愈。
  // appDir 与 Updater 必须同源（打包态即 resources 的上级 = 安装目录）。
  const appDir = path.dirname(process.resourcesPath || projectRoot);
  // N-10：安装目录（Program Files）通常不可写，更新器读写用户配置一律落可写位置。
  const updaterConfig = resolveUpdaterConfigPath({
    userConfigPath,
    userDataPath: app.getPath('userData'),
    fallbackPath: path.join(projectRoot, 'config.json'),
  });
  if (updaterConfig.source === 'fallback') {
    logger.error(
      `警告：更新器未取到可写用户配置路径，回退到旧路径 ${updaterConfig.path}`
        + '（安装目录可能不可写，更新时的配置迁移会失败）。请检查 %APPDATA% 权限。',
      'updater',
    );
  }
  // A：公钥注入顺序 env → 打包态 resources/update-pubkey.pem（存在才读）→ config。
  const updaterKey = resolveUpdaterPublicKey({
    envValue: process.env.CXO_VWS_UPDATER_PUBKEY,
    keyFile: app.isPackaged && process.resourcesPath
      ? path.join(process.resourcesPath, 'update-pubkey.pem')
      : '',
    configValue: config.updater.public_key,
    warn: (message) => logger.error(`警告：${message}`, 'updater'),
  });
  updaterPublicKeySource = updaterKey.source;
  updaterReady = Boolean(updaterKey.publicKey);
  if (!updaterKey.publicKey) {
    logger.error(
      '警告：未配置更新公钥（CXO_VWS_UPDATER_PUBKEY / resources/update-pubkey.pem / config.updater.public_key 均为空），'
        + '「检查更新」将因验签失败而不可用；不会注入任何占位公钥。',
      'updater',
    );
  }

  updater = new Updater({
    appDir,
    appVersion: app.getVersion(),
    channel: config.updater.channel,
    feedUrl: config.updater.feed_url,
    publicKey: updaterKey.publicKey,
    configPath: updaterConfig.path,
    backupRoot: path.join(desktopHome, 'updates', 'backups'),
    preserve: isPortable() ? ['data'] : [],
    logger,
  });

  // #50：崩溃自愈必须在 backend.start() 之前跑一次——上次更新的原子换目录若被断电/强杀打断，
  // 此处把 mtime 最新的 `*.update-old-*` 恢复回 appDir 或清理 `*.update-new-*` 残留。
  // 任何异常都在 recoverInterruptedApply 内被吞成 action='error'，不得阻断启动。
  updateRecovery = summarizeRecovery(recoverInterruptedApply(appDir, { logger }));
  if (updateRecovery.action === 'restored-old') {
    logger.info('启动自愈：检测到上次更新中断，已恢复旧安装目录，启动继续', 'updater');
  } else if (updateRecovery.action === 'cleaned') {
    logger.info('启动自愈：已清理上次更新残留目录，启动继续', 'updater');
  } else if (updateRecovery.action === 'error') {
    logger.error(
      `启动自愈失败（不阻断启动，继续以当前安装目录运行）：${updateRecovery.reason}`,
      'updater',
    );
  } else {
    logger.info('启动自愈：无中断更新残留（noop）', 'updater');
  }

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
    getState: () => desktopState(),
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
