'use strict';

/**
 * 预加载脚本：contextBridge 只暴露一个 `bootstrap` 命名空间。
 * 渲染层（状态页 / 首启向导 / 日志页）只能经由主进程完成特权操作。
 */

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('bootstrap', {
  // 状态
  getStatus: () => ipcRenderer.invoke('bootstrap:status'),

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
