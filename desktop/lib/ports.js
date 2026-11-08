'use strict';

/**
 * 端口与健康检查工具：8200–8210 探测 + `/health` 实例标记握手。
 */

const http = require('http');
const net = require('net');

function probeTcp(port, timeoutMs = 700, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    let settled = false;
    const finish = (inUse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/** GET /health；ok 仅代表 HTTP 200 且响应体可解析为 JSON。 */
function httpHealth(port, timeoutMs = 1200, host = '127.0.0.1') {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    const request = http.get(
      { host, port, path: '/health', timeout: timeoutMs, headers: { Accept: 'application/json' } },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size <= 64 * 1024) chunks.push(chunk);
        });
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try {
            body = JSON.parse(text);
          } catch (_error) {
            body = null;
          }
          finish({
            ok: response.statusCode === 200 && Boolean(body),
            status: response.statusCode || 0,
            body,
          });
        });
      },
    );
    request.on('timeout', () => {
      request.destroy();
      finish({ ok: false, status: 0, body: null, error: 'timeout' });
    });
    request.on('error', (error) => {
      finish({ ok: false, status: 0, body: null, error: error.code || error.message });
    });
  });
}

/** GET 任意路径；ok 仅代表 HTTP 200。用于「端口可导航」探测（如 /ui/ 首帧可达）。 */
function httpProbe(port, probePath = '/', timeoutMs = 1000, host = '127.0.0.1') {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    const request = http.get(
      { host, port, path: probePath, timeout: timeoutMs, headers: { Accept: 'text/html' } },
      (response) => {
        // 只关心状态码；丢弃响应体避免内存占用
        response.resume();
        response.on('end', () => {
          finish({ ok: response.statusCode === 200, status: response.statusCode || 0 });
        });
      },
    );
    request.on('timeout', () => {
      request.destroy();
      finish({ ok: false, status: 0, error: 'timeout' });
    });
    request.on('error', (error) => {
      finish({ ok: false, status: 0, error: error.code || error.message });
    });
  });
}

function portSequence(range) {
  const ports = [];
  for (let port = range.start; port <= range.end; port += 1) ports.push(port);
  return ports;
}

/** 返回端口占用概览，供体检与端口自愈复用。 */
async function inspectPorts(range) {
  const result = [];
  for (const port of portSequence(range)) {
    const inUse = await probeTcp(port);
    const health = inUse ? await httpHealth(port) : null;
    result.push({ port, inUse, health });
  }
  return result;
}

module.exports = { probeTcp, httpHealth, httpProbe, portSequence, inspectPorts };
