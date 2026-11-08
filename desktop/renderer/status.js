'use strict';

const api = window.bootstrap;
const $ = (id) => document.getElementById(id);

function text(id, value) {
  const node = $(id);
  if (node) node.textContent = value || '—';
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

  $('open-ui').disabled = snapshot.state !== 'READY';
}

async function refresh() {
  render(await api.getStatus());
}

api.onStatus(render);

$('open-ui').addEventListener('click', () => api.openUi());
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
    $('detail').textContent = `诊断包已导出：${result.path}`;
  } else if (result && result.saved === false) {
    $('detail').textContent = '已取消导出诊断包';
  }
});
$('open-data').addEventListener('click', () => api.openDir('data'));
$('quit').addEventListener('click', () => api.quit());

refresh().catch((error) => {
  const node = $('error');
  node.textContent = `无法读取桌面壳状态：${error.message}`;
  node.classList.remove('hidden');
});
