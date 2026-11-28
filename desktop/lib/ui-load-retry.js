'use strict';

/**
 * 主界面首帧加载失败的重试策略（纯函数）。
 *
 * 背景：端口可导航（TCP + GET /ui/ 200）后立即加载主界面，仍可能遇到首帧抖动
 * （静态资源尚未就绪、连接被重置等）。此模块把「重试 / 回退状态页」的判定
 * 从 main.js 中抽出，便于 node 单测覆盖所有分支，行为与 Electron 事件解耦。
 */

/** 首帧失败的最大重试次数（超过后回退启动状态页）。 */
const UI_LOAD_MAX_RETRIES = 3;

/**
 * 计算一次 did-fail-load 之后的动作。
 *
 * @param {object} input
 * @param {number} input.attempts 已重试次数（首次失败时为 0）
 * @param {number} [input.maxRetries] 重试上限，默认 3
 * @param {boolean} [input.backendDead] 后端是否已进入 DEAD（熔断/无端口）
 * @returns {{action: 'retry', attempts: number, delayMs: number}
 *   | {action: 'status-page', reason: 'backend-dead' | 'retries-exhausted', attempts: number}}
 */
function planUiLoadRetry({ attempts, maxRetries = UI_LOAD_MAX_RETRIES, backendDead = false }) {
  if (backendDead) {
    return { action: 'status-page', reason: 'backend-dead', attempts };
  }
  if (attempts >= maxRetries) {
    return { action: 'status-page', reason: 'retries-exhausted', attempts };
  }
  const nextAttempts = attempts + 1;
  return { action: 'retry', attempts: nextAttempts, delayMs: 150 * nextAttempts };
}

module.exports = { UI_LOAD_MAX_RETRIES, planUiLoadRetry };
