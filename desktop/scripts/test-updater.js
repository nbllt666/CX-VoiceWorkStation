'use strict';

/**
 * 更新器端到端实测：本地静态更新源 + v1→v2 升级 + 验签拒绝 + 整包哈希拒绝 + 失败回滚。
 *
 * 运行：npm run test:updater
 * 退出码：0 全部 PASS；1 存在 FAIL。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');

const {
  Updater,
  signManifest,
  compareVersions,
  recoverInterruptedApply,
} = require('../lib/updater');
const { buildDelta } = require('../lib/blockmap');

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
// 最小 tar.gz 写入器（与 lib/updater.js 的解包器配套，仅测试使用）
// ---------------------------------------------------------------------------

function tarHeader(name, size, mode, type) {
  const header = Buffer.alloc(512);
  let prefix = '';
  let fileName = name;
  if (Buffer.byteLength(fileName) > 100) {
    const cut = fileName.lastIndexOf('/', fileName.length - 1);
    prefix = fileName.slice(0, cut);
    fileName = fileName.slice(cut + 1);
  }
  header.write(fileName, 0, 100, 'utf8');
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii');
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function listFiles(root, base = root) {
  const output = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      output.push(...listFiles(full, base));
    } else if (entry.isFile()) {
      output.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return output.sort();
}

function createTarGz(sourceDir, archivePath) {
  const blocks = [];
  for (const relative of listFiles(sourceDir)) {
    const data = fs.readFileSync(path.join(sourceDir, ...relative.split('/')));
    blocks.push(tarHeader(relative, data.length, 0o644, '0'));
    blocks.push(data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  fs.writeFileSync(archivePath, zlib.gzipSync(Buffer.concat(blocks)));
  return archivePath;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// ---------------------------------------------------------------------------
// 测试夹具
// ---------------------------------------------------------------------------

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}

function payloadFiles(version, extra = {}) {
  return {
    'package.json': `${JSON.stringify({
      name: 'cx-voiceworkstation-desktop',
      version,
      main: 'main.js',
    }, null, 2)}\n`,
    'main.js': `'use strict';\n// shell ${version}\n`,
    'config.default.json': `${JSON.stringify({
      server: { port: 8200 },
      updater: { channel: 'stable', feed_url: '' },
      newFeature: { enabled: false, newInV2: 'yes' },
    }, null, 2)}\n`,
    'lib/version.js': `module.exports = '${version}';\n`,
    'lib/blob.bin': `${'A'.repeat(3072)}${version}\n`,
    'CX-VoiceWorkStation.exe': `fake-exe-${version}`,
    ...extra,
  };
}

function writeManifest(feedRoot, channel, manifest) {
  const dir = path.join(feedRoot, channel);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function buildManifest({ version, channel, url, archivePath, payloadDir, privateKey, files = true, diff = null }) {
  const manifest = {
    schema: 'cx-vws-update/1',
    version,
    channel,
    url,
    sha256: sha256File(archivePath),
    size: fs.statSync(archivePath).size,
    files: files
      ? listFiles(payloadDir).map((relative) => ({
        path: relative,
        sha256: sha256File(path.join(payloadDir, ...relative.split('/'))),
      }))
      : [],
    diff: diff || { blockmap: null, from: null, algorithm: 'file-level' },
    notes: `测试版本 ${version}`,
    releasedAt: new Date().toISOString(),
  };
  manifest.signature = signManifest(manifest, privateKey);
  return manifest;
}

function startStaticServer(root) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    } catch (_error) {
      response.writeHead(400).end('bad request');
      return;
    }
    requests.push(pathname);
    const target = path.join(root, ...pathname.replace(/^\/+/, '').split('/'));
    if (!path.resolve(target).startsWith(path.resolve(root)) || !fs.existsSync(target)
      || !fs.statSync(target).isFile()) {
      response.writeHead(404).end('not found');
      return;
    }
    const type = target.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type, 'content-length': fs.statSync(target).size });
    fs.createReadStream(target).pipe(response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, baseUrl: `http://127.0.0.1:${port}`, requests });
    });
  });
}

// ---------------------------------------------------------------------------
// 场景
// ---------------------------------------------------------------------------

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxvws-updater-'));
  const install = path.join(root, 'install');
  const feed = path.join(root, 'feed');
  const backups = path.join(root, 'backups');
  const downloads = path.join(root, 'downloads');
  log('INFO', `临时目录 ${root}`);

  const keyA = crypto.generateKeyPairSync('ed25519');
  const keyB = crypto.generateKeyPairSync('ed25519');
  const publicKeyA = keyA.publicKey.export({ type: 'spki', format: 'pem' });
  const publicKeyB = keyB.publicKey.export({ type: 'spki', format: 'pem' });
  const privateKeyA = keyA.privateKey.export({ type: 'pkcs8', format: 'pem' });

  // v1 安装目录（模拟 NSIS 安装后的程序目录 + 用户数据）
  writeTree(install, payloadFiles('1.0.0', {
    'lib/old-only.js': 'module.exports = \'removed-in-v2\';\n',
  }));
  writeTree(install, {
    'config.json': `${JSON.stringify({
      user: { name: 'tester' },
      newFeature: { enabled: true },
    }, null, 2)}\n`,
    'data/user-song.json': `${JSON.stringify({ title: '我的歌', id: 'song-1' })}\n`,
  });

  // v2/v3/beta 载荷
  const payloadV2 = path.join(root, 'payload-v2');
  const payloadV3 = path.join(root, 'payload-v3');
  const payloadBeta = path.join(root, 'payload-beta');
  writeTree(payloadV2, payloadFiles('2.0.0', { 'lib/new-in-v2.js': 'module.exports = \'new\';\n' }));
  writeTree(payloadV3, payloadFiles('3.0.0', { 'lib/new-in-v3.js': 'module.exports = \'v3\';\n' }));
  writeTree(payloadBeta, payloadFiles('2.5.0-beta.1'));

  const archiveV2 = createTarGz(payloadV2, path.join(feed, 'stable', 'CX-VWS-2.0.0-update.tar.gz'));
  const archiveV3 = createTarGz(payloadV3, path.join(feed, 'stable', 'CX-VWS-3.0.0-update.tar.gz'));
  const archiveBeta = createTarGz(payloadBeta, path.join(feed, 'beta', 'CX-VWS-2.5.0-beta.1-update.tar.gz'));

  const { server, baseUrl, requests } = await startStaticServer(feed);
  log('INFO', `静态更新源 ${baseUrl}`);

  const manifestV2 = buildManifest({
    version: '2.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/CX-VWS-2.0.0-update.tar.gz`,
    archivePath: archiveV2,
    payloadDir: payloadV2,
    privateKey: privateKeyA,
  });
  writeManifest(feed, 'stable', manifestV2);

  // 1) 检查 + 下载 + 升级
  const updater = new Updater({
    appDir: install,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
    preserve: ['data'],
  });

  const checked = await updater.check();
  check('check 发现 2.0.0', checked.ok && checked.available && checked.version === '2.0.0', JSON.stringify(checked));

  const downloaded = await updater.download();
  check('download 通过 SHA256', downloaded.ok === true, JSON.stringify(downloaded));

  const applied = await updater.applyDownloaded();
  check('apply 成功', applied.ok === true && applied.version === '2.0.0', JSON.stringify(applied));

  const installedManifest = JSON.parse(fs.readFileSync(path.join(install, 'package.json'), 'utf8'));
  check('版本文件为 2.0.0', installedManifest.version === '2.0.0');
  check('新文件存在', fs.existsSync(path.join(install, 'lib', 'new-in-v2.js')));
  check('旧文件被整包替换移除', !fs.existsSync(path.join(install, 'lib', 'old-only.js')));
  check('用户数据保留', fs.existsSync(path.join(install, 'data', 'user-song.json')));

  const migrated = JSON.parse(fs.readFileSync(path.join(install, 'config.json'), 'utf8'));
  check('config 用户配置保留', migrated.user && migrated.user.name === 'tester', JSON.stringify(migrated));
  check('config 用户覆盖值保留', migrated.newFeature && migrated.newFeature.enabled === true);
  check('config 新增默认字段迁移', migrated.newFeature && migrated.newFeature.newInV2 === 'yes');
  check('升级前已备份', Boolean(applied.backupDir) && fs.existsSync(applied.backupDir));
  const backupManifest = JSON.parse(fs.readFileSync(path.join(applied.backupDir, 'package.json'), 'utf8'));
  check('备份内容为旧版本', backupManifest.version === '1.0.0');
  check('备份不重复包含数据目录', !fs.existsSync(path.join(applied.backupDir, 'data')));

  const journalAfterApply = JSON.parse(fs.readFileSync(`${path.resolve(install)}.update-journal.json`, 'utf8'));
  check('替换事务日志 phase=done', journalAfterApply.phase === 'done'
    && journalAfterApply.to === '2.0.0', JSON.stringify(journalAfterApply));
  check('原子替换后无 .update-old/.update-new 残留',
    !fs.readdirSync(root).some((name) => /\.update-(old|new)-/.test(name)));

  // 2) 签名不符拒绝
  const wrongKeyUpdater = new Updater({
    appDir: install,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyB,
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const wrongKey = await wrongKeyUpdater.check();
  check('错误公钥被拒绝', wrongKey.ok === false && wrongKey.code === 'SIGNATURE_INVALID', JSON.stringify(wrongKey));
  const wrongKeyApply = await wrongKeyUpdater.apply(downloaded.path, manifestV2);
  check('apply 同样拒绝错误签名', wrongKeyApply.ok === false
    && wrongKeyApply.code === 'SIGNATURE_INVALID', JSON.stringify(wrongKeyApply));

  const noKeyUpdater = new Updater({
    appDir: install,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: '',
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const noKey = await noKeyUpdater.check();
  check('未配置公钥被拒绝', noKey.ok === false && noKey.code === 'SIGNATURE_INVALID', JSON.stringify(noKey));

  // 3) 整包哈希不符拒绝
  const payloadTampered = path.join(root, 'payload-tampered');
  writeTree(payloadTampered, payloadFiles('2.0.1'));
  const archiveTampered = createTarGz(payloadTampered, path.join(feed, 'stable', 'CX-VWS-2.0.1-update.tar.gz'));
  const manifestTampered = buildManifest({
    version: '2.0.1',
    channel: 'stable',
    url: `${baseUrl}/stable/CX-VWS-2.0.1-update.tar.gz`,
    archivePath: archiveTampered,
    payloadDir: payloadTampered,
    privateKey: privateKeyA,
  });
  writeManifest(feed, 'stable', manifestTampered);
  fs.appendFileSync(archiveTampered, 'tampered');

  const tamperedUpdater = new Updater({
    appDir: install,
    appVersion: '2.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const tamperedCheck = await tamperedUpdater.check();
  check('发现 2.0.1', tamperedCheck.ok && tamperedCheck.available && tamperedCheck.version === '2.0.1', JSON.stringify(tamperedCheck));
  const tamperedDownload = await tamperedUpdater.download();
  check('哈希不符被拒绝', tamperedDownload.ok === false && tamperedDownload.code === 'SHA256_MISMATCH', JSON.stringify(tamperedDownload));

  // 4) 应用失败自动回滚
  const manifestV3 = buildManifest({
    version: '3.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/CX-VWS-3.0.0-update.tar.gz`,
    archivePath: archiveV3,
    payloadDir: payloadV3,
    privateKey: privateKeyA,
  });
  writeManifest(feed, 'stable', manifestV3);
  const rollbackUpdater = new Updater({
    appDir: install,
    appVersion: '2.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
    preserve: ['data'],
  });
  const checkV3 = await rollbackUpdater.check();
  check('发现 3.0.0', checkV3.ok && checkV3.available && checkV3.version === '3.0.0', JSON.stringify(checkV3));
  const downloadV3 = await rollbackUpdater.download();
  check('3.0.0 下载通过', downloadV3.ok === true, JSON.stringify(downloadV3));
  const failedApply = await rollbackUpdater.applyDownloaded({ failAfterBackup: true });
  check('注入失败后自动回滚', failedApply.ok === false && failedApply.code === 'INJECTED_FAILURE'
    && failedApply.rolledBack === true, JSON.stringify(failedApply));
  const afterFailure = JSON.parse(fs.readFileSync(path.join(install, 'package.json'), 'utf8'));
  check('失败回滚后版本仍为 2.0.0', afterFailure.version === '2.0.0');
  const configAfterFailure = JSON.parse(fs.readFileSync(path.join(install, 'config.json'), 'utf8'));
  check('失败回滚后 config 未丢失', configAfterFailure.user && configAfterFailure.user.name === 'tester');
  const journalAfterFailure = JSON.parse(fs.readFileSync(`${path.resolve(install)}.update-journal.json`, 'utf8'));
  check('替换事务日志 phase=failed', journalAfterFailure.phase === 'failed'
    && journalAfterFailure.code === 'INJECTED_FAILURE', JSON.stringify(journalAfterFailure));

  // 5) 手动回滚到上一版本
  const appliedV3 = await rollbackUpdater.applyDownloaded();
  check('3.0.0 应用成功', appliedV3.ok === true && appliedV3.version === '3.0.0', JSON.stringify(appliedV3));
  const rolledBack = await rollbackUpdater.rollback();
  check('手动回滚成功', rolledBack.ok === true, JSON.stringify(rolledBack));
  const afterRollback = JSON.parse(fs.readFileSync(path.join(install, 'package.json'), 'utf8'));
  check('回滚后版本为 2.0.0', afterRollback.version === '2.0.0');
  const configAfterRollback = JSON.parse(fs.readFileSync(path.join(install, 'config.json'), 'utf8'));
  check('回滚后 config 保留', configAfterRollback.user && configAfterRollback.user.name === 'tester');
  check('回滚后用户数据保留', fs.existsSync(path.join(install, 'data', 'user-song.json')));

  // 6) stable / beta 通道（stable 源回退到 2.0.0，beta 源另有 2.5.0-beta.1）
  writeManifest(feed, 'stable', manifestV2);
  const manifestBeta = buildManifest({
    version: '2.5.0-beta.1',
    channel: 'beta',
    url: `${baseUrl}/beta/CX-VWS-2.5.0-beta.1-update.tar.gz`,
    archivePath: archiveBeta,
    payloadDir: payloadBeta,
    privateKey: privateKeyA,
  });
  writeManifest(feed, 'beta', manifestBeta);

  const stableUpdater = new Updater({
    appDir: install,
    appVersion: '2.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const stableCheck = await stableUpdater.check();
  check('stable 通道忽略 beta 版本', stableCheck.ok === true && stableCheck.available === false,
    JSON.stringify(stableCheck));

  const betaUpdater = new Updater({
    appDir: install,
    appVersion: '2.0.0',
    channel: 'beta',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(install, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const betaCheck = await betaUpdater.check();
  check('beta 通道发现 2.5.0-beta.1', betaCheck.ok && betaCheck.available
    && betaCheck.version === '2.5.0-beta.1', JSON.stringify(betaCheck));
  check('版本比较：beta < 正式版', compareVersions('2.5.0-beta.1', '2.5.0') === -1);

  // 7) blockmap 差分：只下载 descriptor + patch，不下载整包
  const deltaInstall = path.join(root, 'install-delta');
  writeTree(deltaInstall, payloadFiles('1.0.0', {
    'lib/old-only.js': 'module.exports = \'removed-in-v2\';\n',
  }));
  writeTree(deltaInstall, {
    'config.json': `${JSON.stringify({
      user: { name: 'delta-tester' },
      newFeature: { enabled: true },
    }, null, 2)}\n`,
    'data/user-song.json': `${JSON.stringify({ title: '差分保留', id: 'song-delta' })}\n`,
  });
  const deltaDir = path.join(feed, 'stable', 'delta');
  const delta = buildDelta(deltaInstall, payloadV2, {
    blockSize: 1024,
    from: '1.0.0',
    to: '2.0.0',
    outputDir: deltaDir,
  });
  const deltaPatch = path.join(deltaDir, 'update.patch');
  const deltaDescriptor = path.join(deltaDir, 'update.delta.json');
  const deltaManifest = buildManifest({
    version: '2.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/missing-2.0.0.tar.gz`,
    archivePath: archiveV2,
    payloadDir: payloadV2,
    privateKey: privateKeyA,
    diff: {
      algorithm: 'blockmap',
      from: '1.0.0',
      block_size: delta.stats.blockSize,
      descriptor: '/stable/delta/update.delta.json',
      descriptor_sha256: sha256File(deltaDescriptor),
      patch: '/stable/delta/update.patch',
      patch_sha256: sha256File(deltaPatch),
    },
  });
  writeManifest(feed, 'stable', deltaManifest);

  const deltaUpdater = new Updater({
    appDir: deltaInstall,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(deltaInstall, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
    preserve: ['data'],
  });
  const deltaCheck = await deltaUpdater.check();
  check('差分 check 发现 2.0.0', deltaCheck.ok && deltaCheck.available
    && deltaCheck.version === '2.0.0', JSON.stringify(deltaCheck));
  const deltaDownload = await deltaUpdater.download();
  check('差分下载为 blockmap 模式', deltaDownload.ok === true
    && deltaDownload.mode === 'delta', JSON.stringify(deltaDownload));
  check('差分未请求整包', !requests.some((item) => item.includes('missing-2.0.0.tar.gz')));
  const deltaApplied = await deltaUpdater.applyDownloaded();
  check('差分应用成功', deltaApplied.ok === true && deltaApplied.version === '2.0.0',
    JSON.stringify(deltaApplied));
  check('差分 patch 小于整包', Boolean(deltaApplied.delta)
    && deltaApplied.delta.patchBytes < fs.statSync(archiveV2).size,
  `${deltaApplied.delta && deltaApplied.delta.patchBytes} vs ${fs.statSync(archiveV2).size}`);
  check('差分复用旧文件块', Boolean(deltaApplied.delta) && deltaApplied.delta.blocksReused > 0,
    JSON.stringify(deltaApplied.delta));
  const deltaPackage = JSON.parse(fs.readFileSync(path.join(deltaInstall, 'package.json'), 'utf8'));
  check('差分后版本为 2.0.0', deltaPackage.version === '2.0.0');
  check('差分新增文件存在', fs.existsSync(path.join(deltaInstall, 'lib', 'new-in-v2.js')));
  check('差分删除文件移除', !fs.existsSync(path.join(deltaInstall, 'lib', 'old-only.js')));
  check('差分保留用户数据', fs.existsSync(path.join(deltaInstall, 'data', 'user-song.json')));
  const deltaConfig = JSON.parse(fs.readFileSync(path.join(deltaInstall, 'config.json'), 'utf8'));
  check('差分 config 用户值保留', deltaConfig.user && deltaConfig.user.name === 'delta-tester');
  check('差分 config 新默认字段迁移', deltaConfig.newFeature && deltaConfig.newFeature.newInV2 === 'yes');

  // 8) patch 被篡改：清单哈希不变时必须拒绝
  const tamperedPatch = path.join(deltaDir, 'update.tampered.patch');
  fs.copyFileSync(deltaPatch, tamperedPatch);
  fs.appendFileSync(tamperedPatch, 'tampered');
  const tamperedDeltaManifest = buildManifest({
    version: '2.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/missing-2.0.0.tar.gz`,
    archivePath: archiveV2,
    payloadDir: payloadV2,
    privateKey: privateKeyA,
    diff: {
      algorithm: 'blockmap',
      from: '1.0.0',
      block_size: delta.stats.blockSize,
      descriptor: '/stable/delta/update.delta.json',
      descriptor_sha256: sha256File(deltaDescriptor),
      patch: '/stable/delta/update.tampered.patch',
      patch_sha256: sha256File(deltaPatch),
    },
  });
  writeManifest(feed, 'stable', tamperedDeltaManifest);
  const tamperedDeltaUpdater = new Updater({
    appDir: deltaInstall,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(deltaInstall, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const tamperedDeltaCheck = await tamperedDeltaUpdater.check();
  check('篡改差分 check 发现 2.0.0', tamperedDeltaCheck.ok && tamperedDeltaCheck.available,
    JSON.stringify(tamperedDeltaCheck));
  const tamperedDeltaDownload = await tamperedDeltaUpdater.download();
  check('差分 patch 篡改被拒绝', tamperedDeltaDownload.ok === false
    && tamperedDeltaDownload.code === 'PATCH_HASH_MISMATCH', JSON.stringify(tamperedDeltaDownload));

  // 9) descriptor 被篡改：清单哈希不变时必须拒绝
  const tamperedDescriptor = path.join(deltaDir, 'update.tampered.delta.json');
  fs.copyFileSync(deltaDescriptor, tamperedDescriptor);
  fs.appendFileSync(tamperedDescriptor, ' ');
  const tamperedDescriptorManifest = buildManifest({
    version: '2.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/missing-2.0.0.tar.gz`,
    archivePath: archiveV2,
    payloadDir: payloadV2,
    privateKey: privateKeyA,
    diff: {
      algorithm: 'blockmap',
      from: '1.0.0',
      block_size: delta.stats.blockSize,
      descriptor: '/stable/delta/update.tampered.delta.json',
      descriptor_sha256: sha256File(deltaDescriptor),
      patch: '/stable/delta/update.patch',
      patch_sha256: sha256File(deltaPatch),
    },
  });
  writeManifest(feed, 'stable', tamperedDescriptorManifest);
  const tamperedDescriptorUpdater = new Updater({
    appDir: deltaInstall,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(deltaInstall, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  await tamperedDescriptorUpdater.check();
  const tamperedDescriptorDownload = await tamperedDescriptorUpdater.download();
  check('差分 descriptor 篡改被拒绝', tamperedDescriptorDownload.ok === false
    && tamperedDescriptorDownload.code === 'DESCRIPTOR_HASH_MISMATCH',
  JSON.stringify(tamperedDescriptorDownload));

  // 10) 差分源版本与清单不符：applyDelta 拒绝
  const deltaInstall2 = path.join(root, 'install-delta-2');
  writeTree(deltaInstall2, payloadFiles('1.0.0', {
    'lib/old-only.js': 'module.exports = \'removed-in-v2\';\n',
  }));
  const sourceMismatchManifest = buildManifest({
    version: '2.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/missing-2.0.0.tar.gz`,
    archivePath: archiveV2,
    payloadDir: payloadV2,
    privateKey: privateKeyA,
    diff: {
      algorithm: 'blockmap',
      from: '0.9.0',
      block_size: delta.stats.blockSize,
      descriptor: '/stable/delta/update.delta.json',
      descriptor_sha256: sha256File(deltaDescriptor),
      patch: '/stable/delta/update.patch',
      patch_sha256: sha256File(deltaPatch),
    },
  });
  writeManifest(feed, 'stable', sourceMismatchManifest);
  const sourceMismatchUpdater = new Updater({
    appDir: deltaInstall2,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(deltaInstall2, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  await sourceMismatchUpdater.check();
  const sourceMismatchDownload = await sourceMismatchUpdater.download();
  check('源版本不符可下载但 apply 拒绝', sourceMismatchDownload.ok === true,
    JSON.stringify(sourceMismatchDownload));
  const sourceMismatchApply = await sourceMismatchUpdater.applyDownloaded();
  check('差分源版本不符被拒绝', sourceMismatchApply.ok === false
    && sourceMismatchApply.code === 'DELTA_SOURCE_MISMATCH', JSON.stringify(sourceMismatchApply));

  // 11) fail-closed 门禁：无公钥 / 降级 / files 为空 / 包体大小（P1 #48、#64）
  const gateInstall = path.join(root, 'install-gate');
  writeTree(gateInstall, payloadFiles('1.0.0'));
  writeTree(gateInstall, { 'config.json': `${JSON.stringify({ user: { name: 'gate' } }, null, 2)}\n` });

  const buildGateUpdater = (overrides = {}) => new Updater({
    appDir: gateInstall,
    appVersion: '1.0.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(gateInstall, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
    preserve: ['data'],
    ...overrides,
  });

  const noKeyApply = await buildGateUpdater({ publicKey: '' }).apply(archiveV2, manifestV2);
  check('无公钥 apply 被拒绝（SIGNATURE_INVALID）', noKeyApply.ok === false
    && noKeyApply.code === 'SIGNATURE_INVALID', JSON.stringify(noKeyApply));

  const downgradeApply = await buildGateUpdater({ appVersion: '3.0.0' }).apply(archiveV2, manifestV2);
  check('降级 apply 被拒绝（DOWNGRADE_REJECTED）', downgradeApply.ok === false
    && downgradeApply.code === 'DOWNGRADE_REJECTED', JSON.stringify(downgradeApply));

  const sameVersionApply = await buildGateUpdater({ appVersion: '2.0.0' }).apply(archiveV2, manifestV2);
  check('同版本重装被拒绝（DOWNGRADE_REJECTED）', sameVersionApply.ok === false
    && sameVersionApply.code === 'DOWNGRADE_REJECTED', JSON.stringify(sameVersionApply));

  const emptyFilesManifest = buildManifest({
    version: '2.0.0',
    channel: 'stable',
    url: `${baseUrl}/stable/CX-VWS-2.0.0-update.tar.gz`,
    archivePath: archiveV2,
    payloadDir: payloadV2,
    privateKey: privateKeyA,
    files: false,
  });
  const emptyFilesApply = await buildGateUpdater().apply(archiveV2, emptyFilesManifest);
  check('files 为空被拒绝（MANIFEST_INVALID）', emptyFilesApply.ok === false
    && emptyFilesApply.code === 'MANIFEST_INVALID', JSON.stringify(emptyFilesApply));

  const wrongSizeManifest = { ...manifestV2, size: fs.statSync(archiveV2).size + 1 };
  wrongSizeManifest.signature = signManifest(wrongSizeManifest, privateKeyA);
  const wrongSizeApply = await buildGateUpdater().apply(archiveV2, wrongSizeManifest);
  check('包体大小不符被拒绝（PACKAGE_SIZE_MISMATCH）', wrongSizeApply.ok === false
    && wrongSizeApply.code === 'PACKAGE_SIZE_MISMATCH', JSON.stringify(wrongSizeApply));

  const tooLargeApply = await buildGateUpdater().apply(archiveV2, manifestV2, { maxExtractBytes: 1024 });
  check('解压超限被拒绝（ARCHIVE_TOO_LARGE）', tooLargeApply.ok === false
    && tooLargeApply.code === 'ARCHIVE_TOO_LARGE', JSON.stringify(tooLargeApply));
  const gateAfterReject = JSON.parse(fs.readFileSync(path.join(gateInstall, 'package.json'), 'utf8'));
  check('全部拒绝路径未改动安装目录', gateAfterReject.version === '1.0.0', gateAfterReject.version);
  check('拒绝路径未残留 .update-new-*',
    !fs.readdirSync(root).some((name) => name.startsWith('install-gate.update-new-')));

  // 12) 差分基线未绑定当前安装版本（P1 #49）
  const deltaInstall3 = path.join(root, 'install-delta-3');
  writeTree(deltaInstall3, payloadFiles('1.0.0'));
  const baselineUpdater = new Updater({
    appDir: deltaInstall3,
    appVersion: '1.5.0',
    channel: 'stable',
    feedUrl: baseUrl,
    publicKey: publicKeyA,
    configPath: path.join(deltaInstall3, 'config.json'),
    backupRoot: backups,
    downloadDir: downloads,
  });
  const baselineReject = await baselineUpdater.applyDelta(
    deltaDescriptor,
    deltaPatch,
    deltaManifest,
  );
  check('差分基线 ≠ appVersion 被拒绝（DELTA_SOURCE_MISMATCH）', baselineReject.ok === false
    && baselineReject.code === 'DELTA_SOURCE_MISMATCH'
    && String(baselineReject.reason).includes('1.5.0'), JSON.stringify(baselineReject));

  // 13) recoverInterruptedApply 三分支 + 异常分支（P1 #50）
  const recoverRoot = path.join(root, 'recover');
  fs.mkdirSync(recoverRoot, { recursive: true });

  const recoverApp = path.join(recoverRoot, 'install');
  fs.mkdirSync(recoverApp, { recursive: true });
  fs.writeFileSync(path.join(recoverApp, 'leftover.txt'), 'partial', 'utf8');
  const oldOlder = `${recoverApp}.update-old-100`;
  const oldNewer = `${recoverApp}.update-old-200`;
  writeTree(oldOlder, { 'package.json': `${JSON.stringify({ version: '0.9.0' })}\n` });
  writeTree(oldNewer, { 'package.json': `${JSON.stringify({ version: '1.0.0' })}\n` });
  const nowSeconds = Date.now() / 1000;
  fs.utimesSync(oldOlder, nowSeconds - 600, nowSeconds - 600);
  fs.utimesSync(oldNewer, nowSeconds, nowSeconds);
  const restoredOld = recoverInterruptedApply(recoverApp);
  check('自愈：恢复最新旧目录（restored-old）', restoredOld.recovered === true
    && restoredOld.action === 'restored-old' && restoredOld.dir === oldNewer, JSON.stringify(restoredOld));
  check('自愈：恢复后 package.json 就位', fs.existsSync(path.join(recoverApp, 'package.json')));
  check('自愈：恢复后其它残留被清理', !fs.existsSync(oldOlder) && !fs.existsSync(oldNewer));

  const cleanApp = path.join(recoverRoot, 'clean');
  writeTree(cleanApp, { 'package.json': `${JSON.stringify({ version: '2.0.0' })}\n` });
  writeTree(`${cleanApp}.update-old-1`, { 'package.json': `${JSON.stringify({ version: '1.0.0' })}\n` });
  writeTree(`${cleanApp}.update-new-2`, { 'main.js': 'partial' });
  const cleaned = recoverInterruptedApply(cleanApp);
  check('自愈：安装态完好时清理残留（cleaned）', cleaned.recovered === false
    && cleaned.action === 'cleaned' && Array.isArray(cleaned.dirs) && cleaned.dirs.length === 2,
  JSON.stringify(cleaned));
  check('自愈：残留目录已删除', !fs.existsSync(`${cleanApp}.update-old-1`)
    && !fs.existsSync(`${cleanApp}.update-new-2`));

  const noopApp = path.join(recoverRoot, 'noop');
  writeTree(noopApp, { 'package.json': `${JSON.stringify({ version: '2.0.0' })}\n` });
  const noopResult = recoverInterruptedApply(noopApp);
  check('自愈：无需动作返回 noop', noopResult.recovered === false
    && noopResult.action === 'noop', JSON.stringify(noopResult));

  const recoverLogs = [];
  let errorResult;
  let errorThrown = false;
  try {
    errorResult = recoverInterruptedApply(null, {
      logger: { error: (message) => recoverLogs.push(message) },
    });
  } catch (_error) {
    errorThrown = true;
  }
  check('自愈：异常分支不抛出且返回 error', errorThrown === false
    && errorResult && errorResult.recovered === false && errorResult.action === 'error'
    && typeof errorResult.reason === 'string', JSON.stringify(errorResult || 'thrown'));
  check('自愈：异常分支写 logger.error', recoverLogs.length === 1, `${recoverLogs.length}`);

  server.close();
  log('INFO', `共 ${checks} 项断言，失败 ${failures} 项`);
  if (failures === 0) {
    log('INFO', `RESULT=PASS；证据目录 ${root}`);
  } else {
    log('ERROR', `RESULT=FAIL；保留目录 ${root}`);
  }
  if (failures === 0) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  log('ERROR', `测试异常：${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
