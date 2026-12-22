import assert from 'node:assert/strict'
import test from 'node:test'
import { openWorkspace } from './workspace.mjs'

function installAssistant({ approval, failConnection, actionForm } = {}) {
  const root = 'http://127.0.0.1:43102'
  const file = { id: crypto.randomUUID(), name: 'notes.txt', mediaType: 'text/plain', size: 4 }
  const session = {
    sessionId: crypto.randomUUID(), permission: 'manual', attachments: [], draft: '保存的草稿',
    messages: [
      { id: 'question', role: 'user', parts: [{ type: 'text', text: '查看附件' }, { type: 'attachment', file }] },
      { id: 'response', role: 'assistant', createdAt: 10000, endedAt: 18000, parts: [
        { type: 'reasoning-summary', id: 'summary', text: '保留的推理摘要' },
        { type: 'text', text: '## 读取成功\n\n{\"items\": [1, 2]}' },
        ...(approval ? [{ type: 'tool', toolCallId: 'review', local: {
          input: { action: 'readFile', path: 'notes.txt', resolvedPath: 'C:/fixture/notes.txt', limit: 5 },
        } }] : []),
      ] },
    ],
  }
  window.testSessionId = session.sessionId
  const fetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.origin !== root) return fetch(input, init)
    if (url.pathname.endsWith('/models')) return Response.json({ models: [{ id: 'model-b', label: 'Café 模型乙' }] })
    if (url.pathname.includes('/attachments/')) return new Response('预览文本', { headers: { 'Content-Type': 'text/plain' } })
    if (url.pathname.endsWith('/turn/reset') || url.pathname.endsWith('/tavily')) return Response.json({})
    if (url.pathname.endsWith('/turn')) {
      window.testTurn = JSON.parse(init.body)
      if (actionForm) return new Response([
        ...(window.testTurn.input.type === 'message' ? [JSON.stringify({ type: 'tool', toolCallId: 'desktop-action', input: actionForm })] : []),
        JSON.stringify({ type: 'done' }),
      ].join('\n'))
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        start(controller) {
          const send = event => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
          send({ type: 'text', text: '流式' })
          window.finishTurn = () => { send({ type: 'text', text: '回复' }); send({ type: 'done' }); controller.close() }
        },
      }))
    }
    if (url.pathname === '/api/assistant') return Response.json({ configured: true, model: 'demo/model-a', provider: 'demo', modelId: 'model-a', baseUrl: 'https://models.example.test' })
    throw new Error('Unexpected assistant request ' + url.pathname)
  }
  function decorate(internals) {
    if (!internals) return internals
    const invoke = internals.invoke.bind(internals)
    internals.invoke = async (cmd, args) => {
      if (cmd === 'assistant_endpoint') {
        if (failConnection) { failConnection = false; throw new Error('测试服务暂不可用') }
        return { url: root, token: 'test' }
      }
      if (cmd === 'assistant_conversation_load') return { revision: 0, snapshot: JSON.stringify(session) }
      if (cmd === 'assistant_conversation_save') { window.savedConversation = args.snapshot; return args.revision + 1 }
      if (cmd === 'assistant_profiles_list') return { profiles: [], activeProfileId: null }
      if (cmd === 'assistant_tavily_key') return { key: null, configured: false }
      return invoke(cmd, args)
    }
    return internals
  }
  let internals = decorate(window.__TAURI_INTERNALS__)
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true, get: () => internals, set: value => { internals = decorate(value) },
  })
}

test('restores chat, previews attachments, selects a manual model and streams a reply into the same turn', async t => {
  const page = await openWorkspace(t, { path: '/assistant', initialize: installAssistant })
  const chat = page.getByRole('region', { name: 'MultiAWE 助手对话' })
  await chat.getByRole('heading', { name: '读取成功' }).waitFor()
  await chat.getByRole('button', { name: '思考摘要' }).click()
  await chat.getByText('保留的推理摘要').waitFor()
  assert.equal(await chat.locator('pre code').innerText(), '{"items": [1, 2]}')
  await chat.getByRole('button', { name: '查看附件 notes.txt' }).click()
  await page.getByRole('dialog').getByText('预览文本').waitFor()
  await page.waitForFunction(() => getComputedStyle(document.body, '::after').opacity === '1')
  const overlay = page.locator('[data-slot="dialog-overlay"]')
  assert.deepEqual(await overlay.boundingBox(), { x: 0, y: 0, ...page.viewportSize() })
  assert.equal(await overlay.evaluate(el => getComputedStyle(el).backdropFilter), 'none')
  const download = page.getByRole('link', { name: '下载附件' })
  assert.equal(await download.getAttribute('download'), 'notes.txt')
  assert.match(await download.getAttribute('href'), /^data:text\/plain;base64,/)
  await page.keyboard.press('Escape')
  await chat.getByRole('button', { name: '切换模型' }).click()
  const picker = page.getByRole('dialog')
  const searchModel = picker.getByRole('combobox', { name: '搜索或输入模型 ID' })
  await searchModel.fill('ｃａｆｅ')
  await picker.getByRole('option', { name: /Café 模型乙/ }).waitFor()
  await searchModel.fill('agnes-3.0-flash')
  await picker.getByRole('option', { name: '使用 agnes-3.0-flash' }).waitFor()
  await searchModel.press('Enter')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('alertdialog').count(), 0)
  for (const [name, value] of [['权限', 'auto'], ['思考模式', 'enabled']]) {
    const select = chat.getByRole('combobox', { name, exact: true })
    await select.focus()
    await select.selectOption(value)
    const frame = await select.evaluate(el => {
      const css = getComputedStyle(el)
      return [css.outlineStyle, css.boxShadow, css.borderTopWidth]
    })
    assert.deepEqual(frame, ['none', 'none', '0px'])
  }
  const draft = chat.getByRole('textbox', { name: '发给助手的指令' })
  assert.equal(await draft.inputValue(), '保存的草稿')
  await draft.press('Shift+Enter')
  assert.match(await draft.inputValue(), /\n/)
  await draft.fill('流式测试')
  await draft.press('Control+a')
  assert.equal(await draft.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)), '流式测试')
  await draft.press('Enter')
  const log = chat.getByRole('log')
  await log.getByText('流式', { exact: true }).waitFor()
  const turn = await page.evaluate(() => window.testTurn)
  assert.equal(turn.sessionId, await page.evaluate(() => window.testSessionId))
  assert.equal(turn.modelId, 'agnes-3.0-flash')
  assert.equal(turn.permission, 'auto')
  assert.equal(turn.reasoningEffort, 'enabled')
  assert.ok(turn.history.some(entry => entry.text === '查看附件' && entry.attachmentIds.length === 1))
  assert.equal(await log.getAttribute('aria-busy'), 'true')
  assert.equal(await chat.getByRole('button', { name: '停止生成' }).isEnabled(), true)
  await page.evaluate(() => window.finishTurn())
  await log.getByText('流式回复', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('[role=log]')?.getAttribute('aria-busy') === 'false')
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await log.getByText('流式测试').waitFor()
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.getByRole('button', { name: '开始新对话' }).click()
  await chat.getByText('你想让助手做什么？').waitFor()
})

test('Chinese IME can revise a composition and commit the candidate before sending', async t => {
  const page = await openWorkspace(t, { path: '/assistant', initialize: installAssistant })
  const draft = page.getByRole('textbox', { name: '发给助手的指令' })
  await draft.fill('问：')
  await draft.press('End')
  const cdp = await page.context().newCDPSession(page)
  for (const text of ['n', 'ni', 'nihao']) {
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
    assert.equal(await draft.inputValue(), '问：' + text)
  }
  // Some WebView key events omit isComposing while the IME owns Enter.
  await draft.dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  assert.equal(await page.evaluate(() => window.testTurn), undefined)
  await cdp.send('Input.insertText', { text: '你好' })
  assert.equal(await draft.inputValue(), '问：你好')
  await draft.press('Enter')
  await page.waitForFunction(() => window.testTurn?.input.text === '问：你好')
  assert.equal(await draft.inputValue(), '')
  await page.evaluate(() => window.finishTurn())
})

test('restores pending local approval with its original path and range before enabling another message', async t => {
  const page = await openWorkspace(t, { path: '/assistant', initialize: installAssistant, fixture: { approval: true } })
  const approval = page.getByRole('region').filter({ has: page.getByRole('button', { name: '允许一次' }) }).last()
  await approval.getByText('文件内容将发送给当前模型。').waitFor()
  assert.equal(await page.getByRole('textbox', { name: '发给助手的指令' }).count(), 0)
  await approval.getByRole('button', { name: '查看详情' }).click()
  await approval.getByText('从第 1 行开始，最多 5 行').waitFor()
  assert.equal(await approval.getByRole('button', { name: '拒绝' }).isEnabled(), true)
})

test('connection recovery is actionable immediately and required visible options support keyboard selection', async t => {
  const page = await openWorkspace(t, { path: '/assistant', initialize: installAssistant,
    fixture: { failConnection: true, actionForm: { action: 'openFolder' } } })
  const chat = page.getByRole('region', { name: 'MultiAWE 助手对话' })
  await chat.getByText('无法连接助手服务').waitFor()
  await chat.getByRole('button', { name: '重新连接' }).click()
  await chat.getByRole('button', { name: '发送', exact: true }).click()
  const folder = chat.getByRole('group', { name: '目录', exact: true })
  await folder.getByRole('button', { name: '管理器配置目录' }).focus()
  await page.keyboard.press('Home')
  assert.equal(await folder.getByRole('button', { name: '实例资料目录' }).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Space')
  const instance = chat.getByRole('group', { name: '实例', exact: true })
  await instance.waitFor()
  await chat.getByRole('button', { name: '打开', exact: true }).click()
  assert.equal(await instance.getAttribute('aria-invalid'), 'true')
  await instance.getByText('请填写或选择实例。').waitFor()
  const first = instance.getByRole('button').first()
  await first.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  assert.equal(await instance.getByRole('button').nth(1).getAttribute('aria-pressed'), 'true')
  assert.equal(await instance.getAttribute('aria-invalid'), null)
  assert.equal(await page.evaluate(() => window.testRequests.some(request => request.action === 'openFolder')), false)
})

test('the assistant can edit and save an existing source instance proxy', async t => {
  const profile = {
    id: '11111111-1111-4111-8111-111111111111', name: 'Claude A', app: 'claude', note: '',
    color: '#be185d', source: 'default', root: '', proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01T00:00:00Z',
  }
  const page = await openWorkspace(t, { path: '/assistant', initialize: installAssistant, profiles: [profile],
    fixture: { actionForm: { action: 'editInstance', target: profile.id } } })
  const chat = page.getByRole('region', { name: 'MultiAWE 助手对话' })
  await chat.getByRole('button', { name: '发送', exact: true }).click()
  const mode = chat.getByRole('group', { name: '代理模式' })
  assert.equal(await mode.getByRole('button', { name: '跟随系统' }).getAttribute('aria-pressed'), 'true')
  await mode.getByRole('button', { name: '手动指定' }).click()
  const address = 'http://127.0.0.1:7890'
  await chat.getByRole('textbox', { name: 'HTTP 代理地址' }).fill(address)
  await chat.getByRole('button', { name: '保存', exact: true }).click()
  await chat.getByText('已保存 Claude A。', { exact: true }).waitFor()
  const save = await page.evaluate(() => window.testRequests.find(request => request.action === 'saveProfile'))
  assert.equal(save.id, profile.id)
  assert.deepEqual(save.profile.proxy, { mode: 'manual', url: address })
})

test('assistant export keeps the generated password in the local form', async t => {
  const page = await openWorkspace(t, { path: '/assistant', initialize: installAssistant,
    fixture: { actionForm: { action: 'exportInstance', target: '11111111-1111-4111-8111-111111111111' } } })
  const chat = page.getByRole('region', { name: 'MultiAWE 助手对话' })
  await chat.getByRole('button', { name: '发送', exact: true }).click()
  const savePath = chat.getByLabel('保存位置', { exact: true })
  assert.equal(await savePath.inputValue(), 'C:\\Users\\Test\\Downloads\\测试 A.mawemig')
  await savePath.fill('C:/fixture/new.mawemig')
  await chat.getByRole('button', { name: '复制密码' }).click()
  await chat.getByRole('checkbox', { name: '我已单独保存迁移密码' }).check()
  await chat.getByRole('button', { name: '导出', exact: true }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'exportInstance'))
  assert.equal(await page.evaluate(() => window.testRequests.find(r => r.action === 'exportInstance').path), 'C:/fixture/new.mawemig')
  await page.waitForFunction(() => window.testTurn.input.type !== 'message')
  assert.ok(await page.evaluate(() =>
    window.testRequests.find(r => r.action === 'exportInstance').password === window.testCopied &&
    !JSON.stringify([window.testTurn, window.savedConversation]).includes(window.testCopied)))
})
