'use strict';

/**
 * 桌面主进程接线静态 + 纯函数验证（P-2：#50 / N-10 / N-11 / A / B-3）。
 *
 * 不启动 Electron：`desktop/main.js` 顶层 `require('electron')` 且立即取单实例锁，
 * 无法在纯 node 下加载。因此本脚本采用两层验证：
 *   1) 纯函数直调：`lib/updater.js` 新增的 `resolveUpdaterConfigPath` /
 *      `resolveUpdaterPublicKey` / `summarizeRecovery`；
 *   2) 源码级断言：对 `main.js` / `preload.js` / `renderer/index.html` /
 *      `renderer/status.js` 做调用存在性、调用顺序、返回值形状与可见性断言。
 *
 * 每个断言都与「改回旧行为」严格对立：把 `recoverInterruptedApply` 调用删掉、
 * 把 `configPath` 改回 `path.join(projectRoot,'config.json')`、把 `shell.openPath`
 * 删掉、把数据根重探删掉，本脚本都会 FAIL（反证见变更文档第五章）。
 *
 * 运行：node desktop/scripts/test-main-wiring.js
 * 退出码：0 全部 PASS；1 存在 FAIL。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  resolveUpdaterConfigPath,
  resolveUpdaterPublicKey,
  summarizeRecovery,
} = require('../lib/updater');

const desktopDir = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(desktopDir, 'main.js'), 'utf8');
const preloadSource = fs.readFileSync(path.join(desktopDir, 'preload.js'), 'utf8');
const htmlSource = fs.readFileSync(path.join(desktopDir, 'renderer', 'index.html'), 'utf8');
const statusSource = fs.readFileSync(path.join(desktopDir, 'renderer', 'status.js'), 'utf8');

const startedAt = Date.now();
let failures = 0;
let checks = 0;

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function log(level, message) {
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`[${timestamp()}] [${level}] [${elapsed}s] ${message}`);
}

function check(name, condition, detail) {
  checks += 1;
  if (condition) {
    log('INFO', `PASS ${name}`);
  } else {
    failures += 1;
    log('ERROR', `FAIL ${name}${detail ? `：${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// 源码切片工具
// ---------------------------------------------------------------------------

/**
 * 从 `startIndex` 处的第一个 `(` 起做括号配平，返回整个调用表达式原文。
 * 仅用于本测试的源码断言（字符串中的 ASCII 括号在目标文件里均成对出现）。
 *
 * @param {string} source
 * @param {number} startIndex
 * @returns {string|null}
 */
function sliceBalanced(source, startIndex) {
  const open = source.indexOf('(', startIndex);
  if (open < 0) return null;
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(startIndex, index + 1);
    }
  }
  return null;
}

/** 取 `handleTrusted('<channel>', ...)` 的完整调用原文；找不到返回 null。 */
function extractHandler(source, channel) {
  const marker = `handleTrusted('${channel}'`;
  const start = source.indexOf(marker);
  if (start < 0) return null;
  return sliceBalanced(source, start);
}

/** 取 `function <name>(...) { ... }` 的函数原文（按大括号配平）。 */
function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) return null;
  const bodyOpen = source.indexOf('{', start);
  if (bodyOpen < 0) return null;
  let depth = 0;
  for (let index = bodyOpen; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  return null;
}

function indexOrMinusOne(source, needle) {
  return source.indexOf(needle);
}

// ---------------------------------------------------------------------------
// 场景
// ---------------------------------------------------------------------------

function test50RecoverWiring() {
  log('INFO', '—— #50 recoverInterruptedApply 接线');
  check('main.js 从 lib/updater 引入 recoverInterruptedApply',
    /const \{[\s\S]*?recoverInterruptedApply[\s\S]*?\} = require\('\.\/lib\/updater'\)/.test(mainSource));

  const callIndex = indexOrMinusOne(mainSource, 'recoverInterruptedApply(appDir, { logger })');
  check('main.js 以 appDir + logger 调用 recoverInterruptedApply', callIndex >= 0);

  const startIndex = indexOrMinusOne(mainSource, 'await backend.start()');
  check('自愈调用位于 await backend.start() 之前（启动期一次）',
    callIndex >= 0 && startIndex > callIndex, `call=${callIndex} start=${startIndex}`);

  const appDirIndex = indexOrMinusOne(mainSource, 'const appDir = path.dirname(process.resourcesPath || projectRoot);');
  const updaterIndex = indexOrMinusOne(mainSource, 'updater = new Updater({');
  check('appDir 与 Updater 同源（同一条 path.dirname(process.resourcesPath || projectRoot)）',
    appDirIndex >= 0 && updaterIndex > appDirIndex && callIndex > updaterIndex,
    `appDir=${appDirIndex} updater=${updaterIndex} call=${callIndex}`);
  check('Updater 构造使用同一 appDir 变量', /new Updater\(\{[\s\S]{0,80}?appDir,/.test(mainSource));

  check('自愈结果经 summarizeRecovery 压成摘要',
    /updateRecovery = summarizeRecovery\(recoverInterruptedApply\(appDir, \{ logger \}\)\);/.test(mainSource));
  check("自愈 action='error' 只记录不阻断启动",
    /updateRecovery\.action === 'error'[\s\S]{0,320}?不得阻断|不阻断启动|启动自愈失败/.test(mainSource));

  const desktopState = extractFunction(mainSource, 'desktopState') || '';
  check('getState() 暴露 updateRecovery 字段', /updateRecovery: updateRecovery \? \{ \.\.\.updateRecovery \} : null/.test(desktopState));
  check('getState() 仍由 __CX_DESKTOP__ 暴露（E2E 契约不变）',
    /globalThis\.__CX_DESKTOP__ = \{[\s\S]{0,120}?getState: \(\) => desktopState\(\)/.test(mainSource));
  check('自愈结果写日志（tag updater）',
    /logger\.(info|error)\([\s\S]{0,160}?'updater'\)/.test(mainSource));
}

function testN10ConfigPath() {
  log('INFO', '—— N-10 更新器 configPath 指向可写用户配置');

  check('main.js 不再把 configPath 指向 projectRoot/config.json',
    !/configPath:\s*path\.join\(projectRoot, 'config\.json'\)/.test(mainSource));
  check('main.js 使用 resolveUpdaterConfigPath(...).path 作为 configPath',
    /const updaterConfig = resolveUpdaterConfigPath\(\{/.test(mainSource)
    && /configPath: updaterConfig\.path,/.test(mainSource));
  check("configPath 回退到 fallback 时打印警告",
    /updaterConfig\.source === 'fallback'[\s\S]{0,240}?logger\.error\(/.test(mainSource));

  const projectRootConfig = path.join('C:', 'install', 'resources', 'config.json');
  const fromUserConfig = resolveUpdaterConfigPath({
    userConfigPath: 'C:/Users/me/AppData/Roaming/CX-VoiceWorkStation/config.json',
    userDataPath: 'C:/Users/me/AppData/Roaming/CX-VoiceWorkStation',
    fallbackPath: projectRootConfig,
  });
  check('纯函数：优先 userConfigPath',
    fromUserConfig.path === path.resolve('C:/Users/me/AppData/Roaming/CX-VoiceWorkStation/config.json')
    && fromUserConfig.source === 'user-config', JSON.stringify(fromUserConfig));

  const fromUserData = resolveUpdaterConfigPath({
    userConfigPath: '',
    userDataPath: 'C:/Users/me/AppData/Roaming/CX-VoiceWorkStation',
    fallbackPath: projectRootConfig,
  });
  check('纯函数：userConfigPath 为空时回退 app.getPath(userData)/config.json',
    fromUserData.path === path.join('C:/Users/me/AppData/Roaming/CX-VoiceWorkStation', 'config.json')
    && fromUserData.source === 'user-data', JSON.stringify(fromUserData));

  const fallback = resolveUpdaterConfigPath({ fallbackPath: projectRootConfig });
  check('纯函数：两者皆空时回退旧值并标记 fallback（供调用方 warn）',
    fallback.path === path.resolve(projectRootConfig) && fallback.source === 'fallback',
    JSON.stringify(fallback));
  check('纯函数：绝不返回安装目录之外的意外路径（仍返回传入 fallback 的绝对化结果）',
    path.isAbsolute(fallback.path));
}

function testN11OpenDir() {
  log('INFO', '—— N-11 bootstrap:open-dir 真正打开目录');
  const handler = extractHandler(mainSource, 'bootstrap:open-dir');
  check('bootstrap:open-dir handler 存在', Boolean(handler));
  check('handler 声明为 async（需要 await shell.openPath）',
    Boolean(handler) && /async \(_event, which\)/.test(handler));
  check('handler 调用 shell.openPath(target)',
    Boolean(handler) && /await shell\.openPath\(target\)/.test(handler));
  check("openPath 返回非空错误串时返回 OPEN_DIR_FAILED",
    Boolean(handler) && /code: 'OPEN_DIR_FAILED'/.test(handler));
  check('失败分支的 reason 原样带回渲染层',
    Boolean(handler) && /reason: failure/.test(handler));
  check('成功后仍返回 { ok: true, path: target }',
    Boolean(handler) && /return \{ ok: true, path: target \};/.test(handler));
  check('旧行为（只 mkdir 就返回 ok）已不存在',
    Boolean(handler) && !/return \{ ok: true, path: target \};\s*\}\);\s*handleTrusted\('bootstrap:open-log-window'/.test(handler));

  check('status.js 处理 openDir 失败并给出可见提示',
    /api\.openDir\('data'\)/.test(statusSource)
    && /result\.ok === false[\s\S]{0,200}?action-feedback/.test(statusSource));
  check("status.js 使用中文前缀「打开数据目录失败：」",
    /打开数据目录失败：/.test(statusSource));
  check('index.html 存在可见提示节点 #action-feedback',
    /id="action-feedback"/.test(htmlSource));
}

function testUpdateEntry() {
  log('INFO', '—— A 桌面更新入口 + 公钥注入 + 失败原因可见');

  check('index.html 存在「检查更新」按钮', /id="check-update"/.test(htmlSource));
  check('index.html 存在「下载更新」按钮', /id="download-update"/.test(htmlSource));
  check('index.html 存在结果行 #update-result', /id="update-result"/.test(htmlSource));

  check('status.js 调用 checkUpdate', /api\.checkUpdate\(\)/.test(statusSource));
  check('status.js 调用 downloadUpdate', /api\.downloadUpdate\(\)/.test(statusSource));
  check('status.js 渲染 reason 与 code（describeFailure）',
    /function describeFailure\(prefix, result\)[\s\S]{0,400}?result\.reason[\s\S]{0,200}?result\.code/.test(statusSource));
  check("status.js 使用中文前缀「检查更新失败：」", /检查更新失败：/.test(statusSource));
  check("status.js 使用中文前缀「下载更新失败：」", /下载更新失败：/.test(statusSource));
  check('available 时渲染版本号', /发现新版本 \$\{result\.version\}/.test(statusSource));
  check('失败原因不依赖 console', /console\./.test(statusSource) === false);
  check('状态页读取桌面壳状态（getDesktopState）',
    /api\.getDesktopState\(\)/.test(statusSource)
    && /getDesktopState: \(\) => ipcRenderer\.invoke\('bootstrap:desktop-state'\)/.test(preloadSource));
  const stateHandler = extractHandler(mainSource, 'bootstrap:desktop-state');
  check('main.js 注册 bootstrap:desktop-state 且返回 desktopState()',
    Boolean(stateHandler) && /desktopState\(\)/.test(stateHandler));

  const desktopState = extractFunction(mainSource, 'desktopState') || '';
  check('getState() 暴露 updater.available', /updater: \{[\s\S]{0,200}?available: Boolean\(updater\)/.test(desktopState));
  check('getState() 暴露 updater.channel', /channel: config && config\.updater \? config\.updater\.channel : null/.test(desktopState));

  check('公钥注入顺序含 env CXO_VWS_UPDATER_PUBKEY',
    /process\.env\.CXO_VWS_UPDATER_PUBKEY/.test(mainSource));
  check('公钥注入含打包态 resources/update-pubkey.pem（存在才读）',
    /path\.join\(process\.resourcesPath, 'update-pubkey\.pem'\)/.test(mainSource)
    && /fs\.existsSync\(keyFile\)/.test(fs.readFileSync(path.join(desktopDir, 'lib', 'updater.js'), 'utf8')));
  check('公钥注入最后回退 config.updater.public_key',
    /configValue: config\.updater\.public_key/.test(mainSource));
  check('未配置公钥时只警告、不注入占位公钥',
    /未配置更新公钥/.test(mainSource)
    && !/-----BEGIN PUBLIC KEY-----/.test(mainSource)
    && !/-----BEGIN PUBLIC KEY-----/.test(preloadSource));

  // 纯函数：注入顺序与容错
  const pemA = '-----BEGIN PUBLIC KEY-----\nAAA\n-----END PUBLIC KEY-----';
  const pemB = '-----BEGIN PUBLIC KEY-----\nBBB\n-----END PUBLIC KEY-----';
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxvws-wiring-'));
  const keyFile = path.join(tempDir, 'update-pubkey.pem');
  fs.writeFileSync(keyFile, `${pemB}\n`, 'utf8');

  const envWins = resolveUpdaterPublicKey({ envValue: pemA, keyFile, configValue: pemB });
  check('纯函数：env 优先级最高', envWins.publicKey === pemA && envWins.source === 'env',
    JSON.stringify(envWins));

  const escapedEnv = resolveUpdaterPublicKey({ envValue: pemA.replace(/\n/g, '\\n') });
  check('纯函数：单行注入的 \\n 字面量还原为多行 PEM（Windows 环境变量场景）',
    escapedEnv.publicKey === pemA, JSON.stringify(escapedEnv.publicKey));

  const fileWins = resolveUpdaterPublicKey({ envValue: '', keyFile, configValue: pemB });
  check('纯函数：env 为空时读 pem 文件', fileWins.publicKey === pemB && fileWins.source === 'file',
    JSON.stringify(fileWins));

  const missingWarnings = [];
  const configWins = resolveUpdaterPublicKey({
    envValue: '',
    keyFile: path.join(tempDir, 'missing.pem'),
    configValue: pemA,
    warn: (message) => missingWarnings.push(message),
  });
  check('纯函数：文件缺失时 warn 并回退 config（不崩溃）',
    configWins.publicKey === pemA && configWins.source === 'config'
    && missingWarnings.length === 1, `${JSON.stringify(configWins)} warn=${JSON.stringify(missingWarnings)}`);

  const warnings = [];
  const readFailure = resolveUpdaterPublicKey({
    keyFile: tempDir,
    configValue: '',
    warn: (message) => warnings.push(message),
  });
  check('纯函数：路径不是文件时只 warn + 返回空串（不抛异常、不造假公钥）',
    readFailure.publicKey === '' && readFailure.source === 'none' && warnings.length === 1,
    `${JSON.stringify(readFailure)} warn=${JSON.stringify(warnings)}`);

  const nothing = resolveUpdaterPublicKey({});
  check('纯函数：三路都缺时 source=none 且 publicKey 为空串',
    nothing.publicKey === '' && nothing.source === 'none', JSON.stringify(nothing));

  // 纯函数：自愈摘要
  const restored = summarizeRecovery({ recovered: true, action: 'restored-old', dir: 'C:/x' });
  check('纯函数：自愈摘要保留 recovered/action 且丢弃 dir',
    restored.recovered === true && restored.action === 'restored-old' && restored.reason === null
    && Object.keys(restored).length === 3, JSON.stringify(restored));
  const errored = summarizeRecovery({ recovered: false, action: 'error', reason: 'EACCES' });
  check('纯函数：action=error 带 reason', errored.action === 'error' && errored.reason === 'EACCES');
  const unknown = summarizeRecovery({ recovered: false, action: 'weird' });
  check('纯函数：未知 action 归一为 error（不污染状态页）', unknown.action === 'error');
  const nothing2 = summarizeRecovery(null);
  check('纯函数：null 结果归一为 error 且有 reason', nothing2.action === 'error'
    && typeof nothing2.reason === 'string' && nothing2.reason.length > 0);

  fs.rmSync(tempDir, { recursive: true, force: true });
}

function testB3DataRootRetry() {
  log('INFO', '—— B-3 数据根不可写不再永久卡状态页');

  check('存在 15s 重探间隔常量', /const DATA_ROOT_RETRY_MS = 15000;/.test(mainSource));
  check('存在 ensureDataRootRetry / clearDataRootRetry / retryDataRootWritable',
    /function ensureDataRootRetry\(\)/.test(mainSource)
    && /function clearDataRootRetry\(\)/.test(mainSource)
    && /function retryDataRootWritable\(source\)/.test(mainSource));
  check('定时器仅在不可写时注册', /if \(!dataRootState\.ok\) ensureDataRootRetry\(\);/.test(mainSource));
  check('定时器 unref（不阻止进程退出）', /typeof dataRootRetryTimer\.unref === 'function'/.test(mainSource));
  check('重探成功后清除定时器并解除抑制',
    /if \(next\.ok\) \{[\s\S]{0,400}?dataRootNavigateWarned = false;[\s\S]{0,200}?clearDataRootRetry\(\);/.test(mainSource));
  check('探针支持 logFailure:false（避免每 15s 刷同样的 ERROR）',
    /function verifyDataRootWritable\(options = \{\}\)/.test(mainSource)
    && /options\.logFailure !== false/.test(mainSource)
    && /verifyDataRootWritable\(\{ logFailure: false \}\)/.test(mainSource));

  const handler = extractHandler(mainSource, 'bootstrap:open-ui');
  check('bootstrap:open-ui 不再是裸 openUi()', Boolean(handler) && !/\(\) => openUi\(\)/.test(handler));
  check('bootstrap:open-ui 先重探数据根',
    Boolean(handler) && /dataRootState && !dataRootState\.ok/.test(handler)
    && /retryDataRootWritable\('手动打开工作站界面'\)/.test(handler));
  check('重探仍失败时把原因返回渲染层',
    Boolean(handler) && /return \{[\s\S]{0,200}?ok: false,[\s\S]{0,200}?reason: probe\.reason/.test(handler));
  check('重探成功后放行 openUi()', Boolean(handler) && /return openUi\(\);/.test(handler));
  // GN-004 F12：定时重探只广播状态、不自动跳转（避免打断正在读状态页/向导的用户）
  check('定时重探恢复后不自动 openUi（改为广播+用户点击）',
    /retryDataRootWritable\('定时重探'\)\.ok\)/.test(mainSource)
    && !/retryDataRootWritable\('定时重探'\)\.ok\) openUi\(\);/.test(mainSource));
  check('定时重探恢复后广播含 dataRootState（状态页据此启用按钮）',
    /broadcastStatus\(\{[\s\S]{0,200}?dataRootState: \{ \.\.\.next \}/.test(mainSource));
  check('状态页 open-ui 受数据根可写性约束',
    /dataRootOk/.test(statusSource) && /snapshot\.state !== 'READY' \|\| !dataRootOk/.test(statusSource));
}

function testStatusPageConsistency() {
  log('INFO', '—— 状态页 DOM 一致性（避免 $(\'xxx\') 打到不存在的节点）');
  const ids = new Set();
  const pattern = /\$\('([A-Za-z0-9_-]+)'\)/g;
  let match = pattern.exec(statusSource);
  while (match) {
    ids.add(match[1]);
    match = pattern.exec(statusSource);
  }
  const missing = [...ids].filter((id) => !new RegExp(`id="${id}"`).test(htmlSource));
  check(`status.js 引用的 ${ids.size} 个 DOM id 全部存在于 index.html`,
    missing.length === 0 && ids.size > 0, `missing=${JSON.stringify(missing)}`);
  check('状态页引用了更新结果行与操作反馈行',
    ids.has('check-update') && ids.has('download-update')
    && /setLine\('update-result'/.test(statusSource)
    && /setLine\('action-feedback'/.test(statusSource));
}

function main() {
  log('INFO', `源码基准目录 ${desktopDir}`);
  test50RecoverWiring();
  testN10ConfigPath();
  testN11OpenDir();
  testUpdateEntry();
  testB3DataRootRetry();
  testStatusPageConsistency();

  log('INFO', `共 ${checks} 项断言，失败 ${failures} 项`);
  if (failures === 0) log('INFO', 'RESULT=PASS');
  else log('ERROR', 'RESULT=FAIL');
  process.exit(failures === 0 ? 0 : 1);
}

main();
