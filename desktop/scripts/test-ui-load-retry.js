'use strict';

/**
 * 主界面首帧失败重试策略的单测（node 直跑，无 Electron 依赖）。
 *
 * 覆盖：首次失败 → 重试递增延迟；达到上限 → 回退状态页；后端 DEAD → 立即回退。
 * 用法：node desktop/scripts/test-ui-load-retry.js（或 npm run test:ui-retry）
 */

const assert = require('assert');
const { UI_LOAD_MAX_RETRIES, planUiLoadRetry } = require('../lib/ui-load-retry');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

check('首次失败 → 第 1 次重试，延迟 150ms', () => {
  const plan = planUiLoadRetry({ attempts: 0 });
  assert.deepStrictEqual(plan, { action: 'retry', attempts: 1, delayMs: 150 });
});

check('第 2/3 次失败 → 延迟线性递增', () => {
  assert.deepStrictEqual(planUiLoadRetry({ attempts: 1 }), {
    action: 'retry',
    attempts: 2,
    delayMs: 300,
  });
  assert.deepStrictEqual(planUiLoadRetry({ attempts: 2 }), {
    action: 'retry',
    attempts: 3,
    delayMs: 450,
  });
});

check('达到上限 → 回退状态页（retries-exhausted）', () => {
  const plan = planUiLoadRetry({ attempts: UI_LOAD_MAX_RETRIES });
  assert.strictEqual(plan.action, 'status-page');
  assert.strictEqual(plan.reason, 'retries-exhausted');
  assert.strictEqual(plan.attempts, UI_LOAD_MAX_RETRIES);
});

check('后端 DEAD 优先回退状态页（backend-dead）', () => {
  const plan = planUiLoadRetry({ attempts: 0, backendDead: true });
  assert.strictEqual(plan.action, 'status-page');
  assert.strictEqual(plan.reason, 'backend-dead');
});

check('自定义上限生效', () => {
  const plan = planUiLoadRetry({ attempts: 1, maxRetries: 1 });
  assert.strictEqual(plan.action, 'status-page');
});

console.log(`\nUI load retry: ${passed} passed`);
