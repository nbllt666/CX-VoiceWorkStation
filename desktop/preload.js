'use strict';

/**
 * 预加载脚本：contextBridge 只暴露一个 `bootstrap` 命名空间。
 * 渲染层（状态页 / 首启向导 / 日志页）只能经由主进程完成特权操作。
 *
 * 信任边界（P1 #47）：主窗口在「端口可导航」后会导航到 `http://127.0.0.1:<port>/ui/`，
 * 而 preload 是按窗口挂载的。为避免把主进程特权（spawn python 安装引擎 / 退出 /
 * 打开目录 / 重启后端…）交给一个网络源页面，本脚本自门控：
 * **仅本地 `file:` 文档（renderer/ 下的状态页、向导、日志页）才注入桥**。
 * `/ui/` 等非 file: 文档不注入任何命名空间（不提供空对象等降级 API）。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** 当前文档是否为本地页（preload 在文档上下文创建时求值一次）。 */
const isLocalDocument = (() => {
  try {
    return typeof location !== 'undefined' && location.protocol === 'file:';
  } catch (_error) {
    return false;
  }
})();

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function exposeBootstrap() {
  contextBridge.exposeInMainWorld('bootstrap', {
    // 状态
    getStatus: () => ipcRenderer.invoke('bootstrap:status'),
    // 桌面壳自身状态（含 updateRecovery / updater.available），供状态页决定是否显示更新入口
    getDesktopState: () => ipcRenderer.invoke('bootstrap:desktop-state'),

    // 体检 / 安装
    envCheck: () => ipcRenderer.invoke('bootstrap:env-check'),
    installEngine: (options) => ipcRenderer.invoke('bootstrap:install-engine', options),
    cancelInstall: () => ipcRenderer.invoke('bootstrap:cancel-install'),

    // 日志 / 诊断
    logTail: (lines) => ipcRenderer.invoke('bootstrap:log-tail', lines),
    exportDiagnostics: () => ipcRenderer.invoke('bootstrap:export-diagnostics'),
    openLogWindow: () => ipcRenderer.invoke('bootstrap:open-log-window'),

    // 生命周期
    restartBackend: () => ipcRenderer.invoke('bootstrap:restart-backend'),
    quit: () => ipcRenderer.invoke('bootstrap:quit'),
    openDir: (which) => ipcRenderer.invoke('bootstrap:open-dir', which),
    openUi: () => ipcRenderer.invoke('bootstrap:open-ui'),

    // 更新（检查/下载；应用替换需在应用退出后由更新流程执行）
    checkUpdate: () => ipcRenderer.invoke('bootstrap:check-update'),
    downloadUpdate: () => ipcRenderer.invoke('bootstrap:download-update'),

    // 首启向导
    completeSetup: (options) => ipcRenderer.invoke('bootstrap:complete-setup', options),

    // 开机自启
    getAutostart: () => ipcRenderer.invoke('bootstrap:get-autostart'),
    setAutostart: (enabled) => ipcRenderer.invoke('bootstrap:set-autostart', enabled),

    // 事件订阅
    onStatus: (callback) => subscribe('bootstrap:status', callback),
    onInstallEvent: (callback) => subscribe('bootstrap:install-event', callback),
  });
}

// 网络源文档（http/https）不注入任何桥：特权能力只授予本地渲染层。
if (isLocalDocument) exposeBootstrap();
