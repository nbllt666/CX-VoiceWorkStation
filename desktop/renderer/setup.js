'use strict';

const api = window.bootstrap;
const $ = (id) => document.getElementById(id);

let selectedEngine = 'sovits_svc';
let installing = false;
let installed = false;
let pythonReady = false;

function appendLog(line) {
  const node = $('install-log');
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  node.textContent = `${node.textContent === '等待开始…' ? '' : `${node.textContent}\n`}`
    + `[${stamp}] ${line}`;
  node.scrollTop = node.scrollHeight;
}

function checkRow(label, ok, detail) {
  const row = document.createElement('div');
  row.className = 'check';
  const mark = document.createElement('span');
  mark.className = ok ? 'ok' : 'bad';
  mark.textContent = ok ? '✓' : '!';
  const name = document.createElement('span');
  name.className = 'label';
  name.textContent = label;
  const info = document.createElement('span');
  info.textContent = detail;
  row.append(mark, name, info);
  return row;
}

function renderChecks(env) {
  const container = $('checks');
  container.textContent = '';
  pythonReady = Boolean(env.interpreter && env.interpreter.ok);
  const interpreter = env.interpreter || {};
  container.append(checkRow(
    'Python 解释器',
    Boolean(interpreter.ok),
    interpreter.ok
      ? `${interpreter.version}（${interpreter.source}）　${interpreter.exe}`
      : (interpreter.error || '未找到 CPython 3.13').replace(/\n/g, ' '),
  ));

  const disk = env.disk || {};
  container.append(checkRow(
    '磁盘空间',
    Boolean(disk.ok) && Number(disk.freeGB) > 2,
    disk.ok ? `${disk.freeGB} GB 可用 / 共 ${disk.totalGB} GB（${disk.target}）` : (disk.reason || '不可访问'),
  ));

  const gpu = env.gpu || {};
  container.append(checkRow(
    'GPU（nvidia-smi，可选）',
    Boolean(gpu.available),
    gpu.available
      ? gpu.devices.map((item) => `${item.name} / ${item.memory}`).join('；')
      : (gpu.reason || '未检测到 GPU，将使用 CPU'),
  ));

  const ffmpeg = env.ffmpeg || {};
  container.append(checkRow(
    'ffmpeg（MP3 导出）',
    Boolean(ffmpeg.ok),
    ffmpeg.ok ? (ffmpeg.version || ffmpeg.path) : (ffmpeg.reason || '未找到'),
  ));

  const ports = env.ports || [];
  const free = ports.filter((item) => !item.inUse).map((item) => item.port);
  container.append(checkRow(
    '端口可用性',
    free.length > 0,
    free.length > 0
      ? `可用端口：${free[0]}–${free[free.length - 1]}（共 ${free.length} 个）`
      : '8200–8210 全部被占用，请先释放端口',
  ));

  $('install').disabled = !pythonReady || installing;
}

async function runCheck() {
  const container = $('checks');
  container.textContent = '';
  const loading = document.createElement('div');
  loading.className = 'footer-note';
  loading.textContent = '正在体检（解释器 / 磁盘 / GPU / ffmpeg / 端口）…';
  container.append(loading);
  try {
    renderChecks(await api.envCheck());
  } catch (error) {
    container.textContent = `体检失败：${error.message}`;
  }
}

function selectEngine(engine) {
  selectedEngine = engine;
  for (const node of document.querySelectorAll('.choice')) {
    node.classList.toggle('active', node.dataset.engine === engine);
  }
  if (engine === 'sovits_svc') {
    installed = true;
    $('finish').disabled = false;
    appendLog(
      'So-VITS-SVC 为内置引擎，无需下载安装；仍需本机引擎目录与模型就位'
      + '（进入工作站后，翻唱页 / 模型页会显示具体缺失路径与配置项）。',
    );
  }
}

function updateButtons() {
  $('install').disabled = installing || !pythonReady;
  $('cancel').disabled = !installing;
  $('finish').disabled = installing || !installed;
  $('step').textContent = installed ? '3 / 3' : (installing ? '2 / 3' : '1 / 3');
}

async function startInstall() {
  appendLog(`开始安装引擎 ${selectedEngine}（mirror=${$('mirror').value}, device=${$('device').value}）`);
  installing = true;
  installed = false;
  updateButtons();
  try {
    const result = await api.installEngine({
      engine: selectedEngine,
      mirror: $('mirror').value,
      device: $('device').value,
    });
    if (!result || !result.started) {
      appendLog(`无法启动安装：${(result && result.error) || '未知错误'}`);
      installing = false;
      updateButtons();
    }
  } catch (error) {
    appendLog(`无法启动安装：${error.message}`);
    installing = false;
    updateButtons();
  }
}

api.onInstallEvent((event) => {
  if (!event || !event.event) return;
  switch (event.event) {
    case 'spawn':
      appendLog(`执行：${event.command}`);
      break;
    case 'plan':
      appendLog(`安装计划：${event.plan && event.plan.engine ? event.plan.engine : selectedEngine}，`
        + `${event.plan && event.plan.steps ? event.plan.steps.length : 0} 个步骤`);
      break;
    case 'step':
      appendLog(`[${event.status || 'step'}] ${event.step}${event.detail ? `：${event.detail}` : ''}`);
      break;
    case 'error':
      appendLog(`错误：${event.message}`);
      break;
    case 'stderr':
      appendLog(event.message);
      break;
    case 'output':
      appendLog(event.message);
      break;
    case 'exit_code':
      appendLog(`安装器退出码：${event.code}`);
      if (event.code === 0) {
        installed = true;
        appendLog('安装完成。');
      } else {
        appendLog('安装未成功，可查看日志或重试（已下载的缓存会复用）。');
      }
      break;
    case 'process_exit':
      installing = false;
      if (event.code === 0) installed = true;
      updateButtons();
      break;
    default:
      appendLog(event.raw || JSON.stringify(event));
  }
});

$('recheck').addEventListener('click', runCheck);
$('open-logs').addEventListener('click', () => api.openDir('logs'));
$('install').addEventListener('click', startInstall);
$('cancel').addEventListener('click', async () => {
  appendLog('正在取消安装…');
  await api.cancelInstall();
});
$('finish').addEventListener('click', async () => {
  await api.completeSetup({
    engine: selectedEngine,
    mirror: $('mirror').value,
    device: $('device').value,
    installed,
  });
});

for (const node of document.querySelectorAll('.choice')) {
  node.addEventListener('click', () => selectEngine(node.dataset.engine));
}

(async () => {
  const autostart = await api.getAutostart();
  $('autostart').checked = Boolean(autostart.enabled);
  $('autostart').addEventListener('change', async () => {
    const result = await api.setAutostart($('autostart').checked);
    $('autostart').checked = Boolean(result.enabled);
  });
  selectEngine('sovits_svc');
  updateButtons();
  await runCheck();
})();
