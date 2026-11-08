'use strict';

const api = window.bootstrap;
const output = document.getElementById('output');
const meta = document.getElementById('meta');
const auto = document.getElementById('auto');
let timer = null;

async function refresh() {
  const tail = await api.logTail(2000);
  output.textContent = (tail.lines || []).join('\n') || '（暂无日志）';
  output.scrollTop = output.scrollHeight;
  meta.textContent = `${tail.path} · 末 ${(tail.lines || []).length} 行 · `
    + new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function schedule() {
  if (timer) clearInterval(timer);
  if (auto.checked) {
    timer = setInterval(() => {
      refresh().catch(() => {});
    }, 3000);
  }
}

document.getElementById('refresh').addEventListener('click', () => refresh());
document.getElementById('export').addEventListener('click', async () => {
  const result = await api.exportDiagnostics();
  if (result && result.saved) {
    meta.textContent = `诊断包已导出：${result.path}`;
  }
});
document.getElementById('open-dir').addEventListener('click', () => api.openDir('logs'));
auto.addEventListener('change', schedule);

refresh().catch((error) => {
  output.textContent = `读取日志失败：${error.message}`;
});
schedule();
