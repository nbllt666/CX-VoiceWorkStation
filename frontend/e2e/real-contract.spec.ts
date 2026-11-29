import { test, expect } from '@playwright/test'

/**
 * 真实后端契约冒烟（默认 skip，不进入默认门禁）。
 *
 * 为什么单独成文件：默认 `npx playwright test` 由 `playwright.config.ts` 的 webServer
 * 固定 `VITE_MOCK=1`，全部 spec 只验证 Mock 数据层——真实后端的响应形状、
 * 三引擎顺序与错误码没有任何一条被门禁覆盖（审查报告 #55）。
 *
 * 启用方式（PowerShell，需后端已在 8200 运行）：
 *   $env:VW_REAL_E2E = "1"
 *   $env:VW_BASE_URL = "http://127.0.0.1:8200"
 *   cd frontend; npm run e2e:real
 *
 * 约束：
 *   - 不依赖 `playwright.config.ts` 的 baseURL（那里固定 5173 Mock 开发服务器），
 *     一律用 VW_BASE_URL 拼绝对地址，只用 `request` fixture，不开浏览器页面。
 *   - 默认跳过时保持退出码 0，并在终端打印跳过原因；不得为"看起来全绿"而伪造执行。
 *   - 只覆盖 5 条关键契约，不做写操作以外的数据构造；新建草稿在用例内自行删除。
 */

const REAL_ENABLED = process.env.VW_REAL_E2E === '1'
const BASE_URL = (process.env.VW_BASE_URL ?? '').replace(/\/+$/, '')
const ENABLED = REAL_ENABLED && BASE_URL.length > 0

const SKIP_REASON = !REAL_ENABLED
  ? '默认跳过：未设置 VW_REAL_E2E=1（真实后端契约冒烟不在默认 Mock 门禁内）'
  : '默认跳过：VW_BASE_URL 未指向运行中的后端（例如 http://127.0.0.1:8200）'

if (!ENABLED) {
  console.log(
    `[real-contract] ${SKIP_REASON}；启用：$env:VW_REAL_E2E="1"; $env:VW_BASE_URL="http://127.0.0.1:8200"; npm run e2e:real`,
  )
}

/** 三引擎固定顺序（workstation/api/svc.py list_svc_engines 文档口径） */
const ENGINE_ORDER = ['sovits_svc', 'seedvc', 'yingmusic']

test.describe('真实后端契约冒烟', () => {
  test.skip(!ENABLED, SKIP_REASON)

  test('GET /health 返回健康形状', async ({ request }) => {
    const response = await request.get(`${BASE_URL}/health`)
    expect(response.status()).toBe(200)
    const body = await response.json()
    expect(body.status).toBe('healthy')
    expect(typeof body.service).toBe('string')
    expect(typeof body.name).toBe('string')
    expect(body.version).toBe('1.0.0')
    // 桌面壳依赖实例标记与 pid 做端口握手，缺失即视为契约破坏
    expect(typeof body.instance_id).toBe('string')
    expect(typeof body.pid).toBe('number')
  })

  test('POST /api/music/drafts 返回 draft_id 与 version', async ({ request }) => {
    // 后端请求体模型必填：空对象即「建空白草稿」（无 body 会 422）
    const response = await request.post(`${BASE_URL}/api/music/drafts`, { data: {} })
    expect(response.ok()).toBe(true)
    const body = await response.json()
    expect(body.success).toBe(true)
    expect(typeof body.draft_id).toBe('string')
    expect(body.draft_id.length).toBeGreaterThan(0)
    expect(typeof body.version).toBe('number')
    expect(body.changed_paths).toEqual(['$'])
    expect(body.snapshot).toBeTruthy()

    const cleanup = await request.delete(`${BASE_URL}/api/music/drafts/${body.draft_id}`)
    expect([200, 404]).toContain(cleanup.status())
  })

  test('POST /api/music/drafts/{id}/commands 返回 command_result 形状', async ({ request }) => {
    const created = await request.post(`${BASE_URL}/api/music/drafts`, { data: {} })
    expect(created.ok()).toBe(true)
    const draft = await created.json()
    const draftId = draft.draft_id as string

    try {
      const response = await request.post(`${BASE_URL}/api/music/drafts/${draftId}/commands`, {
        data: {
          command: 'add_note',
          args: { draft_id: draftId, track: 'melody', pitch: 'D4', beats: 1 },
        },
      })
      expect(response.ok()).toBe(true)
      const body = await response.json()
      expect(body.success).toBe(true)
      expect(body.draft_id).toBe(draftId)
      expect(body.version).toBe(draft.version + 1)
      // changed_paths 为细粒度前缀（如 melody[0]），只断言形状，不锁具体路径
      expect(Array.isArray(body.changed_paths)).toBe(true)
      expect(body.changed_paths.length).toBeGreaterThan(0)
      expect(Array.isArray(body.snapshot?.melody)).toBe(true)

      // 空栈之外的 undo 与契约一致：version 再 +1，changed_paths 仍为 ['$']
      const undo = await request.post(`${BASE_URL}/api/music/drafts/${draftId}/commands`, {
        data: { command: 'undo', args: { draft_id: draftId } },
      })
      expect(undo.ok()).toBe(true)
      const undone = await undo.json()
      expect(undone.success).toBe(true)
      expect(undone.version).toBe(body.version + 1)
      expect(undone.changed_paths).toEqual(['$'])
    } finally {
      await request.delete(`${BASE_URL}/api/music/drafts/${draftId}`)
    }
  })

  test('GET /api/svc/engines 返回三引擎固定顺序与就绪字段', async ({ request }) => {
    const response = await request.get(`${BASE_URL}/api/svc/engines`)
    expect(response.status()).toBe(200)
    const body = await response.json()
    expect(body.status).toBe('success')
    expect(body.default_engine).toBe('sovits_svc')
    expect(Array.isArray(body.engines)).toBe(true)
    expect(body.engines.map((item: { id: string }) => item.id)).toEqual(ENGINE_ORDER)

    for (const engine of body.engines) {
      expect(typeof engine.name).toBe('string')
      expect(typeof engine.kind).toBe('string')
      expect(typeof engine.ready).toBe('boolean')
      expect(Array.isArray(engine.reasons)).toBe(true)
      expect(typeof engine.models_count).toBe('number')
      expect(typeof engine.install_hint).toBe('string')
      expect(typeof engine.sdk_version).toBe('string')
      // 未就绪必须给出可读原因，不允许静默 ready=false
      if (engine.ready === false) expect(engine.reasons.length).toBeGreaterThan(0)
    }
  })

  test('未知命令返回 COMMAND_UNKNOWN', async ({ request }) => {
    const created = await request.post(`${BASE_URL}/api/music/drafts`, { data: {} })
    expect(created.ok()).toBe(true)
    const draftId = (await created.json()).draft_id as string

    try {
      const response = await request.post(`${BASE_URL}/api/music/drafts/${draftId}/commands`, {
        data: { command: 'not_a_real_command', args: { draft_id: draftId } },
      })
      expect(response.status()).toBe(400)
      const body = await response.json()
      expect(body.success).toBe(false)
      expect(body.error?.code).toBe('COMMAND_UNKNOWN')
      expect(Array.isArray(body.error?.details?.available)).toBe(true)
      expect(body.error.details.available).toContain('add_note')
    } finally {
      await request.delete(`${BASE_URL}/api/music/drafts/${draftId}`)
    }
  })
})
