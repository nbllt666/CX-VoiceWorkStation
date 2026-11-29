import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

const DESKTOP_DIR = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(DESKTOP_DIR, '..');
const ELECTRON_PATH = require('electron') as unknown as string;

// 10#9：桌面壳/后端启动路径可能读写用户配置文件。本 E2E **不再读写仓库根 config.json**
// 的「用户配置」语义，而是把 `CXO_VWS_CONFIG_PATH` 指向 test-results/ 下的临时副本；
// 端口范围、数据根、重启参数全部由环境变量显式给出，测试结果不随开发机本地配置漂移。
// 注意（GN-004 F9）：`desktop/lib/config.js:82` 仍以**只读**方式读取仓库根 config.json
// 作为桌面段覆盖，那是既有只读行为，本 E2E 不改写它。
const TEMP_CONFIG_DIR = path.join(DESKTOP_DIR, 'test-results', 'e2e-config');
const TEMP_CONFIG_PATH = path.join(TEMP_CONFIG_DIR, 'config.json');

// 全部用例的文本证据落盘（与 npx playwright test 的终端输出互为补充）。
const EVIDENCE_LOG = process.env.CXO_VWS_E2E_LOG
  || path.resolve(
    PROJECT_ROOT,
    '.trae',
    'documents',
    'test_reports',
    'desktop_e2e_extended_20261107.log',
  );

type PortRange = [number, number];

const RANGE_MAIN: PortRange = [8390, 8400];
const RANGE_SINGLE: PortRange = [8410, 8420];
const RANGE_OCCUPIED: PortRange = [8200, 8205];
const RANGE_CRASH: PortRange = [8430, 8440];
const RANGE_FUSE: PortRange = [8450, 8460];
const RANGE_LOGS: PortRange = [8470, 8480];
const RANGE_RETRY: PortRange = [8496, 8499];
const RANGE_SLOW: PortRange = [8500, 8503];
const ALL_RANGES: PortRange[] = [
  RANGE_MAIN,
  RANGE_SINGLE,
  RANGE_OCCUPIED,
  RANGE_CRASH,
  RANGE_FUSE,
  RANGE_LOGS,
  RANGE_RETRY,
  RANGE_SLOW,
];

const EXTERNAL_INSTANCE_ID = 'external-occupant-not-cx-vws';

interface DesktopState {
  state: string;
  detail: string;
  port: number | null;
  pid: number | null;
  owned: boolean;
  reused: boolean;
  lastError: string | null;
  instanceId: string;
  logFile: string;
  dataRoot: string;
  projectRoot: string;
}

interface Launched {
  app: ElectronApplication;
  home: string;
  configPath: string;
  env: Record<string, string>;
}

function evidence(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    fs.mkdirSync(path.dirname(EVIDENCE_LOG), { recursive: true });
    fs.appendFileSync(EVIDENCE_LOG, `${line}\n`, 'utf8');
  } catch (_error) {
    // 证据落盘失败不得影响断言
  }
  console.log(line);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  return env;
}

function rangeText(range: PortRange): string {
  return `${range[0]}-${range[1]}`;
}

/**
 * 10#9：生成一次性「用户配置副本」（内容为空对象）。
 *
 * 刻意不读取仓库根 `config.json`：测试只依赖 `config.default.json` + 环境变量，
 * 否则开发机上的 `%APPDATA%` 类路径（data/engines/voice_refs 重定向）会渗入断言。
 * 桌面壳/后端若有写入，也只落在 test-results/ 这个已被忽略的目录里。
 */
function writeTempConfig(): string {
  fs.mkdirSync(TEMP_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(TEMP_CONFIG_PATH, '{}\n', 'utf8');
  return TEMP_CONFIG_PATH;
}

function removeTempConfig(): void {
  try {
    fs.rmSync(TEMP_CONFIG_DIR, { recursive: true, force: true });
  } catch (_error) {
    // 清理失败不影响断言结论；路径位于已忽略的 test-results/
  }
}

async function launchDesktop(
  ports: PortRange,
  extraEnv: Record<string, string> = {},
): Promise<Launched> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cxvws-desktop-'));
  const env: Record<string, string> = {
    ...sanitizedEnv(),
    CXO_VWS_DESKTOP_HOME: home,
    CXO_VWS_DATA_ROOT: path.join(home, 'data'),
    // 10#9：后端用户配置重定向到临时副本（正式名 + 兼容名同时注入）
    CXO_VWS_CONFIG_PATH: TEMP_CONFIG_PATH,
    CXO_VWS_USER_CONFIG: TEMP_CONFIG_PATH,
    CXO_VWS_DESKTOP_PORTS: rangeText(ports),
    CXO_VWS_DESKTOP_SKIP_SETUP: '1',
    ...extraEnv,
  };
  const app = await electron.launch({
    executablePath: ELECTRON_PATH,
    args: [DESKTOP_DIR],
    env,
    timeout: 60000,
  });
  evidence(`launch electron ports=${rangeText(ports)} home=${home} userConfig=${TEMP_CONFIG_PATH}`);
  return { app, home, configPath: TEMP_CONFIG_PATH, env };
}

async function closeDesktop(launched: Launched): Promise<void> {
  try {
    await launched.app.close();
  } catch (_error) {
    // 应用可能已退出
  }
  try {
    fs.rmSync(launched.home, { recursive: true, force: true });
  } catch (_error) {
    // 临时目录可能仍被占用
  }
}

async function readState(app: ElectronApplication): Promise<DesktopState> {
  return app.evaluate(() => (globalThis as any).__CX_DESKTOP__.getState());
}

async function waitForState(
  app: ElectronApplication,
  predicate: (state: DesktopState) => boolean,
  timeoutMs = 90000,
): Promise<DesktopState | null> {
  const deadline = Date.now() + timeoutMs;
  let last: DesktopState | null = null;
  while (Date.now() < deadline) {
    try {
      last = await readState(app);
      if (predicate(last)) return last;
    } catch (_error) {
      // 应用可能正在退出
    }
    await sleep(500);
  }
  return last && predicate(last) ? last : null;
}

async function waitReady(app: ElectronApplication, timeoutMs = 120000): Promise<DesktopState> {
  const state = await waitForState(app, (item) => item.state === 'READY' && Boolean(item.port), timeoutMs);
  expect(state, '后端应在超时前进入 READY').not.toBeNull();
  return state as DesktopState;
}

async function fetchHealth(port: number): Promise<any | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(2500),
    });
    if (response.status !== 200) return null;
    return await response.json();
  } catch (_error) {
    return null;
  }
}

async function healthOk(port: number): Promise<boolean> {
  return (await fetchHealth(port)) !== null;
}

/** 列出所有 uvicorn workstation.main 子进程（含 --port 与父进程）。 */
function listBackendProcesses(): Array<{ pid: number; parentPid: number; commandLine: string }> {
  try {
    const output = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
          + "Where-Object { $_.CommandLine -like '*uvicorn workstation.main*' } | "
          + 'Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress',
      ],
      { encoding: 'utf8', timeout: 30000 },
    );
    const text = output.trim();
    if (!text) return [];
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((item: any) => ({
      pid: Number(item.ProcessId),
      parentPid: Number(item.ParentProcessId),
      commandLine: String(item.CommandLine || ''),
    }));
  } catch (_error) {
    return [];
  }
}

function findBackendPidsInRange(range: PortRange): number[] {
  return listBackendProcesses()
    .filter((item) => {
      const match = item.commandLine.match(/--port\s+(\d+)/);
      if (!match) return false;
      const port = Number(match[1]);
      return port >= range[0] && port <= range[1];
    })
    .map((item) => item.pid);
}

/**
 * uvicorn 显式指定 --workers 时会有一个 supervisor 父进程 + 实际服务子进程，
 * 两者命令行相同；「实例数」按根进程（父进程不在集合内）计。
 */
function findBackendRootPidsInRange(range: PortRange): number[] {
  const matched = listBackendProcesses()
    .filter((item) => {
      const match = item.commandLine.match(/--port\s+(\d+)/);
      if (!match) return false;
      const port = Number(match[1]);
      return port >= range[0] && port <= range[1];
    });
  const pids = new Set(matched.map((item) => item.pid));
  return matched
    .filter((item) => !pids.has(item.parentPid))
    .map((item) => item.pid);
}

function getProcessParent(pid: number): number | null {
  try {
    const output = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`,
      ],
      { encoding: 'utf8', timeout: 20000 },
    );
    const value = Number(output.trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch (_error) {
    return null;
  }
}

/** 判断 childPid 是否为 ancestorPid 的后代（Windows 上 uvicorn supervisor → worker）。 */
function isDescendantPid(childPid: number, ancestorPid: number): boolean {
  let current = getProcessParent(childPid);
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (current === ancestorPid) return true;
    current = getProcessParent(current);
  }
  return false;
}

/** 外部占用者：监听端口并返回可解析的 /health JSON（instance_id 非本应用）。 */
function startExternalHealthServer(port: number): Promise<{ close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => {
        const body = JSON.stringify({
          status: 'healthy',
          service: 'external-occupant',
          instance_id: EXTERNAL_INSTANCE_ID,
          pid: 1,
        });
        socket.end(
          'HTTP/1.1 200 OK\r\n'
            + 'Content-Type: application/json\r\n'
            + `Content-Length: ${Buffer.byteLength(body)}\r\n`
            + 'Connection: close\r\n\r\n'
            + body,
        );
      });
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

/** 模拟后端崩溃：结束整棵进程树（与真实崩溃后的 exit 事件等价）。 */
function killProcessTree(pid: number): void {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 15000,
    });
  } catch (_error) {
    // 进程可能已退出
  }
}

test.beforeAll(() => {
  // 10#9：一次性创建临时用户配置副本（不读仓库根 config.json）
  const created = writeTempConfig();
  evidence(`beforeAll userConfig=${created}（仓库根 config.json 不参与本 E2E 读写）`);
});

test.afterAll(() => {
  // 兜底清理：任何落在测试端口范围内的 uvicorn 残留
  for (const range of ALL_RANGES) {
    for (const pid of findBackendPidsInRange(range)) {
      killProcessTree(pid);
    }
  }
  const leftover = ALL_RANGES.flatMap((range) => findBackendPidsInRange(range));
  evidence(`afterAll leftover uvicorn in test ranges: ${leftover.length === 0 ? 'none' : leftover.join(',')}`);
  // 10#9：删除临时用户配置副本（仓库根 config.json 全程未被触碰）
  removeTempConfig();
  evidence(`afterAll temp userConfig removed=${!fs.existsSync(TEMP_CONFIG_PATH)}`);
});

/**
 * 用例 1（保留）：启动 → READY → 关窗入托盘 → 退出无残留。
 */
test('桌面壳启动后端、关窗入托盘、退出无残留', async () => {
  test.setTimeout(240000);
  const launched = await launchDesktop(RANGE_MAIN);
  const { app } = launched;
  let servicePort = 0;
  try {
    // 1) 窗口加载 + 标题
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page).toHaveTitle(/CX-VoiceWorkStation/);

    // 2) 状态机到达 READY 且 /health 探针通过
    const state = await waitReady(app, 180000);
    servicePort = Number(state.port);
    expect(servicePort).toBeGreaterThanOrEqual(RANGE_MAIN[0]);
    expect(servicePort).toBeLessThanOrEqual(RANGE_MAIN[1]);
    expect(typeof state.instanceId).toBe('string');
    expect(state.instanceId.length).toBeGreaterThan(0);
    evidence(`case1 READY port=${servicePort} pid=${state.pid} instanceId=${state.instanceId}`);

    const health = await fetchHealth(servicePort);
    expect(health).not.toBeNull();
    expect(health.status).toBe('healthy');

    // 主窗口在 READY 后加载后端托管的 /ui/
    await expect
      .poll(() => page.url(), { timeout: 30000 })
      .toContain(`http://127.0.0.1:${servicePort}/ui/`);
    await expect(page).toHaveTitle(/CX-VoiceWorkStation/);

    // 3) 关闭窗口后进程仍在托盘（隐藏而非退出）
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.close();
    });
    await expect
      .poll(
        () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((win) => !win.isVisible())),
        { timeout: 15000 },
      )
      .toBe(true);
    expect(app.windows().length).toBeGreaterThan(0);
    expect(await healthOk(servicePort)).toBe(true);
    evidence('case1 PASS 关窗后窗口隐藏、应用与后端均存活');

    // 4) app.close() 后无残留 uvicorn 进程
    await app.close();
    await expect.poll(() => healthOk(servicePort), { timeout: 20000 }).toBe(false);
    await expect.poll(() => findBackendPidsInRange([servicePort, servicePort]), { timeout: 30000 }).toEqual([]);
    evidence('case1 PASS 退出后端口不可达且无残留 uvicorn');
  } finally {
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_MAIN)) killProcessTree(pid);
  }
});

/**
 * 用例 2：单实例锁 —— 第二个实例必须退出，且不放宽为新建后端。
 */
test('单实例：第二个实例退出并聚焦已有窗口，不新建后端', async () => {
  test.setTimeout(240000);
  const launched = await launchDesktop(RANGE_SINGLE);
  const { app } = launched;
  let second: ElectronApplication | null = null;
  try {
    const before = await waitReady(app);

    // 单实例状态可经 app.evaluate 读取
    const hasLock = await app.evaluate(({ app: electronApp }) => electronApp.hasSingleInstanceLock());
    expect(hasLock).toBe(true);
    evidence(`case2 第一实例持锁 hasSingleInstanceLock=${hasLock}`);

    // 先隐藏窗口，用于验证 second-instance 事件确实唤回已有窗口
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.hide();
    });
    const hidden = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().every((win) => !win.isVisible()),
    );
    expect(hidden).toBe(true);

    // 启动第二个实例（同一 userData / 端口范围）
    let secondError: string | null = null;
    try {
      second = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [DESKTOP_DIR],
        env: launched.env,
        timeout: 30000,
      });
    } catch (error) {
      secondError = String((error as Error).message || error);
    }

    let secondClosed = false;
    if (second) {
      try {
        await second.waitForEvent('close', { timeout: 20000 });
        secondClosed = true;
      } catch (_error) {
        secondClosed = false;
      }
    }
    expect(
      secondError !== null || secondClosed,
      '第二个实例必须退出（单实例锁生效），不得成为第二个可交互实例',
    ).toBe(true);
    evidence(`case2 第二实例退出 secondError=${secondError ? 'yes' : 'no'} secondClosed=${secondClosed}`);

    // 已有窗口被 second-instance 处理器重新显示（聚焦）
    const visibleAgain = await (async () => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const visible = await app.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows().some((win) => win.isVisible()),
        );
        if (visible) return true;
        await sleep(500);
      }
      return false;
    })();
    expect(visibleAgain, '第二个实例触发 second-instance 后，已有窗口应重新显示').toBe(true);
    const focused = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().some((win) => win.isFocused()),
    );
    evidence(`case2 已有窗口重新显示 visible=true isFocused=${focused}（无人值守会话 focus 不作硬断言）`);

    // 后端未被重复拉起
    const after = await readState(app);
    expect(after.state).toBe('READY');
    expect(after.port).toBe(before.port);
    expect(after.pid).toBe(before.pid);
    const health = await fetchHealth(Number(after.port));
    expect(health).not.toBeNull();
    expect(health.pid).toBeGreaterThan(0);
    expect(findBackendRootPidsInRange(RANGE_SINGLE).length).toBe(1);
    evidence(`case2 PASS 后端唯一 pid=${after.pid} port=${after.port}，进程数=1`);
  } finally {
    if (second) {
      try {
        await second.close();
      } catch (_error) {
        // 已退出
      }
    }
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_SINGLE)) killProcessTree(pid);
  }
});

/**
 * 用例 3：端口占用自愈 —— 8200 被外部服务占用时选择 8201+ 并拉起自己的后端。
 */
test('端口占用自愈：8200 被外部服务占用时选择 8201+', async () => {
  test.setTimeout(240000);
  let external: { close: () => Promise<void> } | null = null;
  try {
    external = await startExternalHealthServer(RANGE_OCCUPIED[0]);
  } catch (_error) {
    evidence(`case3 SKIP 端口 ${RANGE_OCCUPIED[0]} 已被占用，无法构造受控外部占用场景`);
    test.skip(true, `端口 ${RANGE_OCCUPIED[0]} 已被其他进程占用，无法构造受控占用场景`);
  }

  const launched = await launchDesktop(RANGE_OCCUPIED);
  const { app } = launched;
  try {
    const state = await waitReady(app);
    expect(state.port).toBeGreaterThanOrEqual(RANGE_OCCUPIED[0] + 1);
    expect(state.port).toBeLessThanOrEqual(RANGE_OCCUPIED[1]);
    expect(state.reused).toBe(false);
    expect(state.owned).toBe(true);
    expect(Number(state.pid)).toBeGreaterThan(0);

    const health = await fetchHealth(Number(state.port));
    expect(health).not.toBeNull();
    expect(health.status).toBe('healthy');
    // 本次 spawn 归属：服务进程必须是桌面壳拉起进程的后代
    // （uvicorn 显式 --workers 1 会形成 supervisor 父进程 + 服务子进程）
    expect(
      isDescendantPid(Number(health.pid), Number(state.pid)),
      `/health.pid=${health.pid} 应为本次 spawn pid=${state.pid} 的后代`,
    ).toBe(true);
    // 不是外部占用者；且必须与桌面壳注入的实例标记一致（严格握手）
    expect(health.instance_id).not.toBe(EXTERNAL_INSTANCE_ID);
    expect(
      health.instance_id,
      '后端 /health.instance_id 应等于桌面壳注入的 CXO_VWS_DESKTOP_INSTANCE_ID',
    ).toBe(state.instanceId);
    evidence(`case3 PASS 选中端口 ${state.port}（8200 已被外部占用），pid=${state.pid}，`
      + `instance_id=${health.instance_id} 与桌面壳一致`);

    // 外部占用者仍在服务，未被误杀
    const occupant = await fetchHealth(RANGE_OCCUPIED[0]);
    expect(occupant).not.toBeNull();
    expect(occupant.instance_id).toBe(EXTERNAL_INSTANCE_ID);
  } finally {
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_OCCUPIED)) killProcessTree(pid);
    if (external) await external.close();
  }
});

/**
 * 用例 4：崩溃重启 —— 杀掉后端子进程后由 DEGRADED 恢复 READY。
 */
test('崩溃重启：杀掉后端子进程后 DEGRADED 恢复 READY', async () => {
  test.setTimeout(300000);
  const launched = await launchDesktop(RANGE_CRASH, { CXO_VWS_DESKTOP_RESTART_BACKOFF: '0' });
  const { app } = launched;
  try {
    const before = await waitReady(app);
    const oldPid = Number(before.pid);
    expect(oldPid).toBeGreaterThan(0);
    const logFile = before.logFile;
    evidence(`case4 kill backend pid=${oldPid} port=${before.port}`);

    killProcessTree(oldPid);

    // 新 pid 进入 READY（旧 pid 不得复用为判定依据）
    const recovered = await waitForState(
      app,
      (item) => item.state === 'READY' && Boolean(item.pid) && item.pid !== oldPid,
      120000,
    );
    expect(recovered, '后端应在崩溃后自动重启并回到 READY').not.toBeNull();
    const newState = recovered as DesktopState;
    expect(Number(newState.pid)).toBeGreaterThan(0);
    expect(newState.pid).not.toBe(oldPid);

    const health = await fetchHealth(Number(newState.port));
    expect(health).not.toBeNull();
    expect(health.status).toBe('healthy');
    expect(
      isDescendantPid(Number(health.pid), Number(newState.pid)),
      `/health.pid=${health.pid} 应为重启后 spawn pid=${newState.pid} 的后代`,
    ).toBe(true);
    expect(await healthOk(Number(newState.port))).toBe(true);

    // 状态机证据：日志中出现 DEGRADED 与重启记录
    const log = fs.readFileSync(logFile, 'utf8');
    expect(log).toContain('状态切换 DEGRADED');
    expect(log).toContain('后端进程退出');
    expect(log).toMatch(/第 1 次重启将在 0s 后进行/);
    expect(log).toContain('状态切换 READY');

    // 不得留下重复后端
    expect(findBackendRootPidsInRange(RANGE_CRASH).length).toBe(1);
    evidence(`case4 PASS 崩溃后新 pid=${newState.pid} port=${newState.port}，DEGRADED→READY 已记录`);
  } finally {
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_CRASH)) killProcessTree(pid);
  }
});

/**
 * 用例 5：熔断 —— 连续崩溃达到上限后进入 DEAD，不再无限重启。
 */
test('熔断：连续崩溃达到上限后进入 DEAD 且不再重启', async () => {
  test.setTimeout(360000);
  const launched = await launchDesktop(RANGE_FUSE, {
    CXO_VWS_DESKTOP_RESTART_BACKOFF: '0',
    CXO_VWS_DESKTOP_RESTART_MAX: '3',
    // 放宽观察窗口，确保 4 次崩溃全部落在同一计数窗口内（计数逻辑与默认一致）
    CXO_VWS_DESKTOP_RESTART_WINDOW: '120',
  });
  const { app } = launched;
  try {
    const killed: number[] = [];
    let dead: DesktopState | null = null;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const ready = await waitForState(
        app,
        (item) => item.state === 'READY' && Boolean(item.pid) && !killed.includes(Number(item.pid)),
        120000,
      );
      expect(ready, `第 ${attempt} 次崩溃前应处于 READY`).not.toBeNull();
      const pid = Number((ready as DesktopState).pid);
      killed.push(pid);
      evidence(`case5 attempt=${attempt} kill pid=${pid}`);
      killProcessTree(pid);

      const afterKill = await waitForState(app, (item) => item.state !== 'READY', 20000);
      if (afterKill && afterKill.state === 'DEAD') {
        dead = afterKill;
        break;
      }
    }

    if (!dead) {
      dead = await waitForState(app, (item) => item.state === 'DEAD', 30000);
    }
    expect(dead, '连续崩溃达到 max_retries 后必须熔断为 DEAD').not.toBeNull();
    const finalState = dead as DesktopState;
    expect(String(finalState.detail)).toContain('熔断');
    evidence(`case5 PASS 熔断 state=${finalState.state} detail=${finalState.detail} kills=${killed.join(',')}`);

    // 熔断后不得再自动重启
    await sleep(10000);
    const still = await readState(app);
    expect(still.state).toBe('DEAD');
    expect(still.pid).toBeNull();
    expect(findBackendPidsInRange(RANGE_FUSE).length).toBe(0);
    evidence('case5 PASS 10s 内未再次拉起后端（进程数=0）');

    // 主窗口切到本地诊断页（file:// 状态页）
    const onStatusPage = await (async () => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        if (app.windows().some((win) => win.url().startsWith('file://'))) return true;
        await sleep(500);
      }
      return false;
    })();
    expect(onStatusPage, '熔断后主窗口应展示本地诊断/状态页').toBe(true);

    const log = fs.readFileSync(finalState.logFile, 'utf8');
    expect(log).toContain('触发熔断');
    evidence('case5 PASS 诊断页已展示且日志含「触发熔断」');
  } finally {
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_FUSE)) killProcessTree(pid);
  }
});

/**
 * 用例 6：日志与诊断 —— 日志文件真实落盘；诊断导出函数返回可解析文件路径（不弹窗）。
 */
test('日志与诊断：日志文件存在且诊断导出返回路径', async () => {
  test.setTimeout(240000);
  const launched = await launchDesktop(RANGE_LOGS);
  const { app } = launched;
  try {
    const state = await waitReady(app);

    expect(fs.existsSync(state.logFile)).toBe(true);
    const log = fs.readFileSync(state.logFile, 'utf8');
    expect(log).toContain('启动 CX-VoiceWorkStation 桌面壳');
    expect(log).toContain('状态切换 READY');
    expect(log).toContain('[backend]');
    expect(log).toMatch(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[(INFO|ERROR)\] \[\d+\.\ds\]/);
    evidence(`case6 日志存在 ${state.logFile}（${fs.statSync(state.logFile).size} bytes，含后端 stdout/stderr）`);

    // 直接调用内部模块（不弹窗）：构造 + 脱敏 + 写盘
    const diagnostics = require(path.join(DESKTOP_DIR, 'lib', 'diagnostics.js'));
    const { RotatingLogger } = require(path.join(DESKTOP_DIR, 'lib', 'logger.js'));
    const logger = new RotatingLogger(path.dirname(state.logFile));
    const payload = diagnostics.buildDiagnostics({
      app: { getVersion: () => '0.1.0-e2e' },
      backend: { snapshot: () => state },
      config: {
        dataRoot: path.join(launched.home, 'data'),
        engineRoot: path.join(launched.home, 'engines'),
        raw: { db: { password: 'secret' }, api_key: 'k', nested: { token: 't', ok: 1 } },
      },
      envCheck: { checkedAt: new Date().toISOString(), interpreter: { ok: true } },
      logger,
      desktopHome: launched.home,
      projectRoot: PROJECT_ROOT,
    });

    expect(payload.format).toBe('cx-vws-diagnostics/1');
    expect(payload.config.db.password).toBe('***');
    expect(payload.config.api_key).toBe('***');
    expect(payload.config.nested.token).toBe('***');
    expect(payload.config.nested.ok).toBe(1);
    expect(payload.logs.length).toBeGreaterThan(0);

    const fileName = diagnostics.diagnosticsFileName();
    expect(fileName).toMatch(/^CX-VWS-diagnostics-\d{8}-\d{6}\.json$/);
    const target = path.join(launched.home, 'diagnostics', fileName);
    const returned = diagnostics.writeDiagnostics(target, payload);
    expect(returned).toBe(target);
    expect(fs.existsSync(returned)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(returned, 'utf8'));
    expect(parsed.versions.app).toBe('0.1.0-e2e');
    expect(parsed.backend.state).toBe('READY');
    evidence(`case6 PASS 诊断包写出 ${returned}（${fs.statSync(returned).size} bytes，密钥字段已脱敏）`);
  } finally {
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_LOGS)) killProcessTree(pid);
  }
});

/**
 * 用例 7：托盘图标交互（显式 SKIP）。
 * 无人值守会话无法定位/点击 Windows 系统托盘图标，「关窗入托盘」行为已由用例 1 断言。
 */
test('托盘图标点击与右键菜单（SKIP：无桌面交互会话）', async () => {
  evidence('case7 SKIP 托盘图标需人工/桌面交互，无法在无人值守会话稳定自动化；关窗入托盘已由 case1 覆盖');
  test.skip(
    true,
    '无人值守会话无法定位并点击 Windows 系统托盘图标（Tray 实例未对外暴露）；'
      + '关窗隐藏到托盘的行为已由「桌面壳启动后端、关窗入托盘、退出无残留」用例断言',
  );
});

/**
 * 用例 8：冷启动 3 秒内直达主界面（spec: 桌面启动 3 秒内显示主界面）。
 * 起点 = Electron spawn 时间戳（主进程内 `Date.now() - process.uptime()`，不含 Playwright 握手）；
 * 终点 = 主窗口 /ui/ did-finish-load 且 isVisible()=true。
 */
const RANGE_TIMING: PortRange = [8481, 8489];

interface StartupTiming {
  processStartMs: number;
  navigableAt: number | null;
  uiLoadedAt: number | null;
  totalMs: number | null;
  backendNavigableMs: number | null;
}

async function readTiming(app: ElectronApplication): Promise<StartupTiming | null> {
  try {
    return await app.evaluate(
      () => (globalThis as any).__CX_DESKTOP__?.getState()?.timing || null,
    );
  } catch (_error) {
    return null;
  }
}

/** 等待主进程记录 /ui/ 首帧完成（totalMs 非空）。 */
async function waitUiTiming(app: ElectronApplication, timeoutMs = 90000): Promise<StartupTiming | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const timing = await readTiming(app);
    if (timing && timing.totalMs !== null) return timing;
    await sleep(100);
  }
  return readTiming(app);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** 主窗口是否已显示且 URL 为 /ui/。 */
async function uiWindowVisible(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .some((win) => win.isVisible() && /\/ui\//.test(win.webContents.getURL())),
  );
}

test('冷启动 3 秒内直达主界面（3 次冷启动计时）', async () => {
  test.setTimeout(600000);
  const samples: Array<{ total: number; navigable: number | null; ui: number }> = [];
  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const launched = await launchDesktop(RANGE_TIMING, { CXO_VWS_DESKTOP_SKIP_SETUP: '1' });
      const { app } = launched;
      try {
        const timing = await waitUiTiming(app, 90000);
        expect(timing, `第 ${attempt} 次冷启动应完成 /ui/ 首帧`).not.toBeNull();
        const mark = timing as StartupTiming;
        expect(mark.totalMs, '主进程应记录启动总耗时').not.toBeNull();

        // 终点复核：主窗口 URL 为 /ui/ 且可见
        const page = await app.firstWindow();
        await expect
          .poll(() => page.url(), { timeout: 20000 })
          .toContain('/ui/');
        await expect
          .poll(() => uiWindowVisible(app), { timeout: 20000 })
          .toBe(true);

        const total = Number(mark.totalMs);
        const ui = mark.uiLoadedAt !== null ? mark.uiLoadedAt - mark.processStartMs : total;
        samples.push({ total, navigable: mark.backendNavigableMs, ui });
        evidence(
          `case8 attempt=${attempt} spawnToUi=${total}ms `
            + `backendNavigable=${mark.backendNavigableMs === null ? '未记录' : `${mark.backendNavigableMs}ms`} `
            + `uiFirstFrame=${ui}ms url=${page.url()}`,
        );
      } finally {
        await closeDesktop(launched);
        for (const pid of findBackendPidsInRange(RANGE_TIMING)) killProcessTree(pid);
      }
    }

    const totals = samples.map((item) => item.total);
    const mid = median(totals);
    const max = Math.max(...totals);
    evidence(`case8 SUMMARY totals=[${totals.join(',')}]ms median=${mid}ms max=${max}ms`);
    expect(mid, `3 次冷启动中位数=${mid}ms 应 ≤3000ms`).toBeLessThanOrEqual(3000);
    expect(max, `单次冷启动最大值=${max}ms 应 ≤3300ms`).toBeLessThanOrEqual(3300);
    evidence('case8 PASS 冷启动 3 秒内直达主界面');
  } finally {
    for (const pid of findBackendPidsInRange(RANGE_TIMING)) killProcessTree(pid);
  }
});

/**
 * 用例 9：主界面首帧失败自动重试。
 *
 * 通过主进程 session.webRequest 取消第一次 /ui/ 主文档请求，制造真实 did-fail-load，
 * 断言重试日志 + 最终仍进入 /ui/ 且窗口可见（不白屏、不长期停留状态页）。
 */
test('主界面首帧失败自动重试（拦截首个 /ui/ 请求）', async () => {
  test.setTimeout(240000);
  const launched = await launchDesktop(RANGE_RETRY);
  const { app } = launched;
  try {
    // 后端尚未可导航（约 2.5s），先安装拦截器：只取消第一次 /ui/ 主文档请求
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const fails: Array<{ code: number; description: string; url: string; main: boolean }> = [];
      (globalThis as any).__CX_FAILS__ = fails;
      win.webContents.on('did-fail-load', (_event, code, description, url, isMain) => {
        fails.push({ code, description, url, main: isMain });
      });
      let blocked = false;
      win.webContents.session.webRequest.onBeforeRequest(
        { urls: ['<all_urls>'] },
        (details, callback) => {
          if (!blocked && details.resourceType === 'mainFrame' && /\/ui\//.test(details.url)) {
            blocked = true;
            callback({ cancel: true });
            return;
          }
          callback({});
        },
      );
      (globalThis as any).__CX_RETRY_BLOCKED__ = () => blocked;
    });

    const timing = await waitUiTiming(app, 90000);
    expect(timing?.totalMs, '重试后仍应完成 /ui/ 首帧').not.toBeNull();

    const page = await app.firstWindow();
    const fails = await app.evaluate(() => (globalThis as any).__CX_FAILS__ ?? []);
    evidence(`case9 did-fail-load 事件: ${JSON.stringify(fails)}`);
    await expect.poll(() => page.url(), { timeout: 30000 }).toContain('/ui/');
    await expect.poll(() => uiWindowVisible(app), { timeout: 20000 }).toBe(true);

    const blocked = await app.evaluate(() => (globalThis as any).__CX_RETRY_BLOCKED__?.() ?? false);
    expect(blocked, '应确实拦截了第一次 /ui/ 请求').toBe(true);

    const state = await readState(app);
    const log = fs.readFileSync(state.logFile, 'utf8');
    expect(log).toMatch(/主界面加载失败.*次重试/);
    evidence(`case9 PASS 首帧失败已重试并恢复: url=${page.url()} total=${timing?.totalMs}ms`);
  } finally {
    await closeDesktop(launched);
    for (const pid of findBackendPidsInRange(RANGE_RETRY)) killProcessTree(pid);
  }
});

/**
 * 用例 10：慢启动（>3s）。
 *
 * 用两个「只接受 TCP、不响应 HTTP」的静默监听占用端口范围前两位：
 * 桌面壳对每个占用端口会等待 /health 1.2s 超时后再试下一个，
 * 后端实际启动被推迟 → 可导航时间 >3s。断言：
 * 1) 期间主窗口显示可读启动状态页（file:// 与「正在启动后端服务」）；
 * 2) 端口可导航后自动切到 /ui/，不等 /health READY 的额外等待；
 * 3) 计时记录 backendNavigableMs > 3000（证明走的是慢启动路径）。
 */
test('慢启动 >3s：状态页可读且就绪后自动切换', async () => {
  test.setTimeout(240000);
  const silentServers: net.Server[] = [];
  const silentSockets = new Set<net.Socket>();
  const startSilent = (port: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        silentSockets.add(socket);
        socket.on('close', () => silentSockets.delete(socket));
        socket.on('error', () => {});
      });
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.unref();
        silentServers.push(server);
        resolve();
      });
    });
  try {
    await startSilent(RANGE_SLOW[0]);
    await startSilent(RANGE_SLOW[0] + 1);
    evidence(`case10 静默占用端口 ${RANGE_SLOW[0]}, ${RANGE_SLOW[0] + 1}`);

    const launched = await launchDesktop(RANGE_SLOW);
    const { app } = launched;
    try {
      const page = await app.firstWindow();
      // 启动早期：本地状态页可读（不是白屏）
      await expect.poll(() => page.url(), { timeout: 8000 }).toContain('renderer/index.html');
      await expect(page.locator('body')).toContainText(/运行状态|正在启动后端服务/);
      const onStatusPage = await app.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()
          .some((win) => win.isVisible() && win.webContents.getURL().startsWith('file://')),
      );
      expect(onStatusPage, '慢启动期间主窗口应可见并显示状态页').toBe(true);
      evidence('case10 启动早期状态页可见且文案可读');

      // 端口可导航后自动切换
      await expect.poll(() => page.url(), { timeout: 120000 }).toContain('/ui/');
      await expect.poll(() => uiWindowVisible(app), { timeout: 30000 }).toBe(true);
      const timing = await waitUiTiming(app, 60000);
      expect(timing?.totalMs, '慢启动也应完成 /ui/ 首帧').not.toBeNull();
      expect(
        Number(timing?.backendNavigableMs),
        `本案应构造 >3s 慢启动（实际 ${timing?.backendNavigableMs}ms）`,
      ).toBeGreaterThan(3000);
      evidence(
        `case10 PASS 慢启动自动切换: navigable=${timing?.backendNavigableMs}ms total=${timing?.totalMs}ms`,
      );
    } finally {
      evidence('case10 开始关闭应用');
      await closeDesktop(launched);
      evidence('case10 应用已关闭');
      for (const pid of findBackendPidsInRange(RANGE_SLOW)) killProcessTree(pid);
      evidence('case10 残留后端已清理');
    }
  } finally {
    for (const socket of silentSockets) socket.destroy();
    silentSockets.clear();
    for (const server of silentServers) {
      // 静默监听可能仍持有半开连接：先断开，close 只等待句柄释放（有限等待，避免挂起用例）
      server.closeAllConnections?.();
      await Promise.race([
        new Promise<void>((done) => server.close(() => done())),
        sleep(3000),
      ]);
    }
    evidence('case10 静默端口已释放');
  }
});
