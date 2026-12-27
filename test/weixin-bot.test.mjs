import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const PLUGIN = path.join(ROOT, 'weixin-bot')
const entry = JSON.parse(readFileSync(path.join(PLUGIN, 'plugin.json'), 'utf8')).extensions['sh.kettu']
const source = readFileSync(path.join(PLUGIN, entry.script), 'utf8')

const ref = (id, botId = `bot-${id}`) => ({ id, botId, botName: `Bot ${id}`, botHandle: `h${id}` })
const BASE = 'https://ilinkai.weixin.qq.com'
const CREDS = {
  c1: { botId: 'abc123@im.bot', botToken: 'tok-secret-1', apiBaseUrl: BASE },
}

const textMsg = (overrides = {}) => ({
  seq: 1,
  message_id: 'msg-1',
  from_user_id: 'wx-user-1',
  to_user_id: 'abc123@im.bot',
  client_id: 'client-1',
  create_time_ms: 1_800_000_000_000,
  message_type: 1,
  message_state: 2,
  context_token: 'ctx-1',
  item_list: [{ type: 1, text_item: { text: 'hello' } }],
  ...overrides,
})

const widthOf = (text) => [...text].reduce((width, sign) => width + (sign.codePointAt(0) > 0x2e80 ? 2 : 1), 0)

test('manifest follows the Kettu plugin rules', () => {
  const manifest = JSON.parse(readFileSync(path.join(PLUGIN, 'plugin.json'), 'utf8'))
  assert.equal(manifest.license, 'MIT')
  assert.match(manifest.version, /^1\.\d+\.\d+$/)
  assert.match(entry.kettu, /^>=\d+\.\d+\.\d+\s*\|\|\s*0\.0\.0$/)
  assert.equal(entry.format, 1)
  assert.equal(entry.api, 1)
  assert.equal(entry.script, './sh.kettu/main.js')
  assert.equal(entry.category, 'bots')
  assert.ok(manifest.keywords.length > 0)
  for (const text of [entry.title, entry.description]) assert.deepEqual(Object.keys(text).sort(), ['en', 'zh-CN'])
  for (const text of Object.values(entry.description)) assert.ok(widthOf(text) <= 60, text)

  const channel = entry.botChannels[0]
  assert.equal(channel.id, 'weixin')
  assert.equal(channel.capabilities.outboundFiles, undefined)
  assert.equal(channel.connection.ownerIdentity, 'connection')
  assert.deepEqual(
    channel.connection.fields.map((field) => [field.key, field.type, field.required === true]),
    [
      ['botId', 'string', true],
      ['botToken', 'secret', true],
      ['apiBaseUrl', 'url', false],
    ],
  )
  assert.deepEqual(channel.roles.map((role) => [role.id, role.default]), [['member', 'ignore']])
  for (const item of [...entry.views, ...entry.botChannels]) {
    if (item.description) assert.deepEqual(Object.keys(item.description).sort(), ['en', 'zh-CN'])
  }
  assert.ok(entry.permissions.includes('bots.bridge'))
  assert.ok(entry.permissions.includes('network:*.weixin.qq.com'))
  for (const ev of ['botChannel.start', 'botChannel.stop', 'botChannel.reply', 'botChannel.send', 'botChannel.test']) {
    assert.ok(source.includes(`kettu.on('${ev}'`), ev)
  }
  assert.ok(source.includes("kettu.on('view.data'"))
  assert.ok(source.includes("kettu.on('ui.message'"))

  const login = entry.views.find((view) => view.id === 'login')
  assert.equal(login.kind, 'custom')
  assert.equal(login.page, true)
  assert.equal(login.fallback, 'status')
  assert.ok(entry.views.some((view) => view.id === 'status' && view.kind === 'page'))
  for (const file of ['index.html', 'app.js', 'style.css', 'qrcode.js']) {
    assert.ok(statSync(path.join(PLUGIN, 'sh.kettu', 'ui', file)).size > 0, file)
  }
  const page = readFileSync(path.join(PLUGIN, 'sh.kettu', 'ui', 'app.js'), 'utf8')
  assert.ok(!page.includes('innerHTML') && !page.includes('eval('))
})

test('script, READMEs and icon meet the listing rules', () => {
  assert.ok(source.startsWith('// @ts-check\n'))
  assert.ok(statSync(path.join(PLUGIN, entry.script)).size <= 256 * 1024)
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const text = readFileSync(path.join(PLUGIN, file), 'utf8')
    assert.ok(text.length > 200 && text.length <= 4000, `${file} has ${text.length} characters`)
    assert.ok(!/^#{1,6} /m.test(text) && !text.includes('```') && !/\*\*|\]\(/.test(text), file)
  }
  const icon = readFileSync(path.join(PLUGIN, 'assets', 'icon.png'))
  assert.equal(icon.readUInt32BE(16), 512)
  assert.equal(icon.readUInt32BE(20), 512)
  assert.equal(icon[25], 2)
  assert.ok(icon.length <= 512 * 1024)
})

test('connection test checks credential shape without calling WeChat', async () => {
  const plugin = load('weixin-bot', {
    credentials: {
      good: CREDS.c1,
      empty: { botId: '', botToken: '', apiBaseUrl: BASE },
      evil: { ...CREDS.c1, apiBaseUrl: 'https://example.com' },
      http: { ...CREDS.c1, apiBaseUrl: 'http://ilinkai.weixin.qq.com' },
    },
  })
  assert.deepEqual(await plugin.hook('botChannel.test', { channel: 'weixin', connection: ref('good'), draft: true }), {
    ok: true,
    identity: { id: 'abc123@im.bot', label: 'abc123@im.bot' },
  })
  const empty = await plugin.hook('botChannel.test', { channel: 'weixin', connection: ref('empty') })
  assert.equal(empty.ok, false)
  const evil = await plugin.hook('botChannel.test', { channel: 'weixin', connection: ref('evil') })
  assert.equal(evil.ok, false)
  assert.match(evil.error, /weixin\.qq\.com/)
  const http = await plugin.hook('botChannel.test', { channel: 'weixin', connection: ref('http') })
  assert.equal(http.ok, false)
  assert.equal(plugin.requests.length, 0)
})

function weixin({ updates = [], config = { ret: 0, typing_ticket: 'typing-1' }, send, fail } = {}) {
  let index = 0
  const sent = []
  const fetch = async (req) => {
    const url = req.url
    const api = /\/ilink\/bot\/([a-z_/]+)/.exec(url)?.[1] ?? ''
    if (fail?.(api, req)) throw fail(api, req)
    switch (api) {
      case 'getupdates':
        return { body: updates[Math.min(index++, updates.length - 1)] ?? { ret: 0, msgs: [], get_updates_buf: 'c-0' } }
      case 'getconfig':
        return { body: config }
      case 'sendtyping':
      case 'msg/notifystart':
      case 'msg/notifystop':
        return { body: { ret: 0 } }
      case 'sendmessage': {
        sent.push(req.body)
        return { body: send ? send(req.body) : { ret: 0, message_id: 'sent-1' } }
      }
      default:
        throw new Error(`unexpected ${req.method} ${url}`)
    }
  }
  return { fetch, sent }
}

test('long poll routes messages, keeps the cursor and filters what it cannot carry', async () => {
  const fake = weixin({
    updates: [
      {
        ret: 0,
        get_updates_buf: 'cursor-1',
        msgs: [
          textMsg(),
          textMsg({
            seq: 2,
            message_id: 'msg-2',
            message_type: 2,
            item_list: [{ type: 1, text_item: { text: 'from another bot' } }],
          }),
          textMsg({
            seq: 3,
            message_id: 'msg-3',
            context_token: 'ctx-3',
            item_list: [{ type: 2, image_item: { url: 'x' } }],
          }),
          textMsg({ seq: 4, message_id: 'msg-4', message_state: 1 }),
          textMsg({
            seq: 5,
            message_id: 'msg-5',
            context_token: 'ctx-5',
            item_list: [
              { type: 1, text_item: { text: '' } },
              { type: 3, voice_item: { text: 'voice words' } },
            ],
          }),
          textMsg({
            seq: 6,
            message_id: 'msg-6',
            item_list: [
              {
                type: 1,
                text_item: { text: 'answer to that' },
                ref_msg: { title: 'Old title', message_item: { type: 1, text_item: { text: 'quoted text' } } },
              },
            ],
          }),
        ],
      },
      { ret: 0, msgs: [], get_updates_buf: 'cursor-1' },
    ],
  })
  const plugin = load('weixin-bot', { credentials: CREDS, fetch: fake.fetch })
  await plugin.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await plugin.advance(30)

  const poll = plugin.requests.find((req) => req.url === `${BASE}/ilink/bot/getupdates`)
  assert.ok(poll)
  assert.equal(poll.method, 'POST')
  assert.equal(poll.headers.authorization, 'Bearer tok-secret-1')
  assert.equal(poll.headers.authorizationtype, 'ilink_bot_token')
  assert.equal(poll.headers['ilink-app-id'], 'bot')
  assert.equal(poll.headers['ilink-app-clientversion'], '196608')
  assert.match(poll.headers['x-wechat-uin'], /^[A-Za-z0-9+/]+=*$/)
  assert.equal(poll.body.get_updates_buf, '')
  assert.equal(poll.body.base_info.channel_version, '3.0.0/kettu-weixin-bot-1.0.0')
  assert.equal(poll.body.base_info.bot_agent, 'Kettu/1.0.0')
  assert.equal(poll.timeoutMs, 45_000)

  assert.deepEqual(
    plugin.inbounds.map((msg) => [msg.messageId, msg.text]),
    [
      ['msg-1', 'hello'],
      ['msg-2', 'from another bot'],
      ['msg-3', '[图片]'],
      ['msg-5', 'voice words'],
      ['msg-6', 'answer to that'],
    ],
  )
  const first = plugin.inbounds[0]
  assert.equal(first.channel, 'weixin')
  assert.equal(first.connection, 'c1')
  assert.equal(first.chatId, 'wx-user-1')
  assert.equal(first.senderId, 'wx-user-1')
  assert.equal(first.isDirect, true)
  assert.equal(first.threadId, null)
  assert.equal(first.chatTitle, null)
  assert.equal(first.role, 'member')
  assert.equal(first.dedupId, 'weixin:c1:wx-user-1:msg-1')
  assert.equal(first.fromBot, undefined)
  assert.equal(plugin.inbounds[1].fromBot, true)
  assert.deepEqual(plugin.inbounds[4].quoted, { authorLabel: 'WeChat message', text: 'Old title | quoted text' })

  assert.equal(plugin.storage.get('cursor:c1'), 'cursor-1')
  assert.deepEqual(plugin.storage.get('contexts:c1'), { 'wx-user-1': 'ctx-1' })

  assert.equal(plugin.channelStatuses[0].state, 'connecting')
  const connected = plugin.channelStatuses.find((status) => status.state === 'connected')
  assert.equal(connected.detail, null)
  assert.deepEqual(connected.identity, { id: 'abc123@im.bot', label: 'abc123@im.bot' })

  assert.ok(plugin.requests.some((req) => req.url === `${BASE}/ilink/bot/getconfig`))
  assert.ok(plugin.requests.some((req) => req.url === `${BASE}/ilink/bot/sendtyping`))
  const typing = plugin.requests.find((req) => req.url === `${BASE}/ilink/bot/sendtyping`)
  assert.deepEqual(typing.body, {
    ilink_user_id: 'wx-user-1',
    typing_ticket: 'typing-1',
    status: 1,
    base_info: { channel_version: '3.0.0/kettu-weixin-bot-1.0.0', bot_agent: 'Kettu/1.0.0' },
  })

  // The next poll sends the saved cursor and starts fresh: no second copy of the same messages.
  await plugin.advance(80)
  const polls = plugin.requests.filter((req) => req.url === `${BASE}/ilink/bot/getupdates`)
  assert.ok(polls.length >= 2)
  assert.equal(polls[1].body.get_updates_buf, 'cursor-1')
  assert.equal(plugin.inbounds.length, 5)

  await plugin.emit('botChannel.stop', { channel: 'weixin', connection: 'c1' })
  await plugin.advance(0)
  assert.equal(plugin.pendingTimers(), 0)
  assert.equal(plugin.channelStatuses.at(-1).state, 'off')
  assert.ok(plugin.requests.some((req) => req.url === `${BASE}/ilink/bot/msg/notifystop`))
})

test('bot messages reach a host that knows roles and are ignored by an older one', async () => {
  const botMessage = textMsg({
    message_id: 'msg-bot',
    message_type: 2,
    item_list: [{ type: 1, text_item: { text: 'bot says hi' } }],
  })
  const fake = weixin({ updates: [{ ret: 0, msgs: [botMessage], get_updates_buf: 'c-1' }] })
  const newer = load('weixin-bot', { credentials: CREDS, fetch: fake.fetch })
  await newer.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await newer.advance(30)
  assert.equal(newer.inbounds.length, 1)
  assert.equal(newer.inbounds[0].fromBot, true)
  await newer.emit('botChannel.stop', { channel: 'weixin', connection: 'c1' })

  const older = load('weixin-bot', { credentials: CREDS, fetch: fake.fetch, olderKettu: true })
  await older.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await older.advance(30)
  assert.equal(older.inbounds.length, 0)
  await older.emit('botChannel.stop', { channel: 'weixin', connection: 'c1' })
})

test('replies carry the context token, split long text and keep 64-bit ids', async () => {
  const fake = weixin({
    updates: [{ ret: 0, msgs: [textMsg()], get_updates_buf: 'c-1' }],
    send: (body) =>
      body.msg.item_list[0].text_item.text === 'hello later'
        ? '{"ret":0,"message_id":18446744073709551615}'
        : body.msg.to_user_id === 'bad'
          ? { ret: -1, errmsg: 'refused by WeChat' }
          : { ret: 0, message_id: 'sent-1' },
  })
  const plugin = load('weixin-bot', { credentials: CREDS, fetch: fake.fetch })
  await plugin.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await plugin.advance(30)
  const poll = plugin.requests.find((req) => req.url === `${BASE}/ilink/bot/getupdates`)
  assert.ok(poll)

  const long = 'x'.repeat(2500)
  await plugin.emit('botChannel.reply', {
    channel: 'weixin',
    connection: 'c1',
    chatId: 'wx-user-1',
    payload: { title: 'Title', body: long, meta: 'meta line' },
  })
  assert.equal(fake.sent.length, 2)
  const texts = fake.sent.map((body) => body.msg.item_list[0].text_item.text)
  assert.ok(texts.every((text) => text.length <= 2000))
  assert.equal(texts.join(''), `Title\n${long}\n\nmeta line`)
  for (const body of fake.sent) {
    assert.equal(body.msg.from_user_id, '')
    assert.equal(body.msg.to_user_id, 'wx-user-1')
    assert.equal(body.msg.message_type, 2)
    assert.equal(body.msg.message_state, 2)
    assert.equal(body.msg.context_token, 'ctx-1')
    assert.equal(body.msg.item_list[0].type, 1)
    assert.equal(body.base_info.bot_agent, 'Kettu/1.0.0')
    assert.ok(body.msg.client_id.length > 0)
  }
  const sendReq = plugin.requests.find((req) => req.url === `${BASE}/ilink/bot/sendmessage`)
  assert.equal(sendReq.headers.authorization, 'Bearer tok-secret-1')

  await plugin.emit('botChannel.stop', { channel: 'weixin', connection: 'c1' })
  await plugin.advance(0)

  // Proactive send without a running connection uses the kept credentials and stored context.
  fake.sent.length = 0
  const result = await plugin.hook('botChannel.send', {
    channel: 'weixin',
    connection: 'c1',
    chatId: 'wx-user-1',
    payload: { body: 'hello later' },
  })
  assert.deepEqual(result, { ok: true, messageId: '18446744073709551615' })
  assert.equal(fake.sent[0].msg.context_token, 'ctx-1')
  assert.equal(fake.sent[0].msg.item_list[0].text_item.text, 'hello later')

  fake.sent.length = 0
  const refused = await plugin.hook('botChannel.send', {
    channel: 'weixin',
    connection: 'c1',
    chatId: 'bad',
    payload: { body: 'nope' },
  })
  assert.deepEqual(refused, { ok: false, error: 'refused by WeChat' })

  // A new chat has no context token yet; the message still goes out.
  fake.sent.length = 0
  await plugin.hook('botChannel.send', {
    channel: 'weixin',
    connection: 'c1',
    chatId: 'new-chat',
    payload: { body: 'first' },
  })
  assert.equal('context_token' in fake.sent[0].msg, false)
})

test('a stale session pauses for an hour and a refused token stops with an error', async () => {
  const stale = weixin({ updates: [{ ret: -14, errmsg: 'session timeout' }] })
  const plugin = load('weixin-bot', { credentials: CREDS, fetch: stale.fetch })
  await plugin.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await plugin.advance(30)
  const paused = plugin.channelStatuses.at(-1)
  assert.equal(paused.state, 'reconnecting')
  assert.match(paused.detail, /stale/)
  assert.equal(plugin.pendingTimers(), 1)
  await plugin.advance(60 * 60_000)
  assert.ok(plugin.requests.filter((req) => req.url.endsWith('/getupdates')).length >= 2)
  await plugin.emit('botChannel.stop', { channel: 'weixin', connection: 'c1' })
  await plugin.advance(0)

  const denied = load('weixin-bot', {
    credentials: CREDS,
    fetch: async () => ({ status: 401, body: { ret: -1 } }),
  })
  await denied.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await denied.advance(30)
  const failed = denied.channelStatuses.at(-1)
  assert.equal(failed.state, 'error')
  assert.match(failed.detail, /token/i)
  assert.equal(denied.pendingTimers(), 0)
})

test('errors and logs never show the bot token', async () => {
  const plugin = load('weixin-bot', {
    credentials: CREDS,
    fetch: async () => {
      throw new Error('socket closed while sending tok-secret-1')
    },
  })
  await plugin.emit('botChannel.start', { channel: 'weixin', connection: ref('c1') })
  await plugin.advance(30)
  const status = plugin.channelStatuses.at(-1)
  assert.equal(status.state, 'reconnecting')
  assert.equal(status.detail.includes('tok-secret-1'), false)
  assert.match(status.detail, /<token>/)
  for (const log of plugin.logs) assert.equal(log.text.includes('tok-secret-1'), false, log.text)
  await plugin.emit('botChannel.stop', { channel: 'weixin', connection: 'c1' })
  await plugin.advance(0)
})

/** A fake WeChat login server: QR status answers queue up in order. */
function loginServer(statuses, credentials = {}) {
  let index = 0
  return async (req) => {
    if (req.url === `${BASE}/ilink/bot/get_bot_qrcode?bot_type=3`) {
      return { body: { qrcode: 'qr-ticket-1', qrcode_img_content: 'https://weixin.qq.com/login/qr-ticket-1' } }
    }
    if (req.url.includes('/ilink/bot/get_qrcode_status')) {
      const next = statuses[Math.min(index++, statuses.length - 1)]
      return { body: typeof next === 'function' ? next(req) : next }
    }
    if (req.url.endsWith('/getupdates')) return { body: { ret: 0, msgs: [], get_updates_buf: '' } }
    return { body: { ret: 0 } }
  }
}

test('QR login asks for the phone number, follows a redirect host and confirms', async () => {
  let sawVerifyCode = null
  const statuses = [
    { status: 'wait' },
    { status: 'need_verifycode' },
    (req) => {
      sawVerifyCode = new URL(req.url).searchParams.get('verify_code')
      return { status: 'scaned_but_redirect', redirect_host: 'ilinkai2.weixin.qq.com' }
    },
    { status: 'scaned' },
    (req) => {
      assert.ok(req.url.startsWith('https://ilinkai2.weixin.qq.com/ilink/bot/get_qrcode_status?'))
      return {
        status: 'confirmed',
        bot_token: 'wx-token-new',
        ilink_bot_id: 'new@im.bot',
        baseurl: 'https://ilinkai.weixin.qq.com',
        ilink_user_id: 'owner-1',
      }
    },
  ]
  const requests = []
  const server = loginServer(statuses)
  const plugin = load('weixin-bot', {
    fetch: (req) => {
      requests.push(req)
      return server(req)
    },
  })
  await plugin.emit('ui.message', {
    view: 'login',
    frame: 'frame-1',
    locale: 'en',
    message: { type: 'open' },
  })
  assert.deepEqual(plugin.posted.at(-1).message, { type: 'idle' })
  assert.equal(plugin.posted.at(-1).frame, 'frame-1')

  await plugin.emit('ui.message', {
    view: 'login',
    frame: 'frame-1',
    locale: 'en',
    message: { type: 'start' },
  })
  await plugin.advance(0)
  const qr = requests.find((req) => req.url.includes('get_bot_qrcode'))
  assert.ok(qr)
  assert.equal(qr.method, 'POST')
  assert.equal(qr.headers['authorization'], undefined)
  assert.equal(qr.headers['ilink-app-id'], 'bot')
  assert.equal(qr.headers.authorizationtype, 'ilink_bot_token')
  assert.deepEqual(qr.body, { local_token_list: [] })
  assert.ok(
    plugin.posted.some(
      (item) =>
        item.message.type === 'qr' && item.message.qr === 'https://weixin.qq.com/login/qr-ticket-1',
    ),
  )
  assert.deepEqual(plugin.posted.at(-1).message, { type: 'pin', retry: false })
  assert.ok(plugin.pendingTimers() >= 1)

  await plugin.emit('ui.message', {
    view: 'login',
    frame: 'frame-1',
    locale: 'en',
    message: { type: 'verify', code: '123456' },
  })
  await plugin.advance(0)
  assert.equal(sawVerifyCode, '123456')
  assert.ok(plugin.posted.some((item) => item.message.type === 'status' && item.message.status === 'scaned'))
  const done = plugin.posted.at(-1).message
  assert.deepEqual(done, {
    type: 'done',
    botId: 'new@im.bot',
    botToken: 'wx-token-new',
    apiBaseUrl: 'https://ilinkai.weixin.qq.com',
  })
  assert.equal(plugin.pendingTimers(), 0)

  // Opening the page again shows the last login result until a new login starts.
  await plugin.emit('ui.message', { view: 'login', frame: 'frame-2', message: { type: 'open' } })
  assert.deepEqual(plugin.posted.at(-1).message, done)
})

test('QR login reports a wrong PIN again, refuses foreign redirect hosts and shows errors', async () => {
  let polls = 0
  const server = async (req) => {
    if (req.url.includes('get_bot_qrcode')) {
      return { body: { qrcode: 'qr-2', qrcode_img_content: 'qr-content-2' } }
    }
    if (req.url.includes('get_qrcode_status')) {
      polls++
      if (polls === 1) return { body: { status: 'need_verifycode' } }
      if (polls === 2) return { body: { status: 'need_verifycode' } }
      return { body: { status: 'binded_redirect' } }
    }
    return { body: { ret: 0 } }
  }
  const plugin = load('weixin-bot', { fetch: server })
  await plugin.emit('ui.message', { view: 'login', frame: 'f', message: { type: 'start' } })
  await plugin.advance(0)
  assert.equal(plugin.posted.find((item) => item.message.type === 'pin').message.retry, false)
  await plugin.emit('ui.message', { view: 'login', frame: 'f', message: { type: 'verify', code: '000000' } })
  await plugin.advance(0)
  assert.equal(plugin.posted.filter((item) => item.message.type === 'pin').length, 2)
  assert.equal(plugin.posted.filter((item) => item.message.type === 'pin').at(-1).message.retry, true)
  await plugin.emit('ui.message', { view: 'login', frame: 'f', message: { type: 'verify', code: '654321' } })
  await plugin.advance(0)
  const error = plugin.posted.at(-1).message
  assert.equal(error.type, 'error')
  assert.match(error.error, /bound/i)

  const badHost = load('weixin-bot', {
    fetch: loginServer([
      { status: 'scaned_but_redirect', redirect_host: 'evil.example.com' },
      { status: 'expired' },
      { status: 'expired' },
      { status: 'expired' },
      { status: 'expired' },
    ]),
  })
  const urls = []
  const originalFetch = badHost.requests.push.bind(badHost.requests)
  badHost.requests.push = (item) => {
    urls.push(item.url)
    return originalFetch(item)
  }
  await badHost.emit('ui.message', { view: 'login', frame: 'f', message: { type: 'start' } })
  await badHost.advance(0)
  assert.ok(urls.every((url) => !url.includes('evil.example.com')))
  const failed = badHost.posted.at(-1).message
  assert.equal(failed.type, 'error')
  assert.match(failed.error, /expired/i)
})

test('the fallback page explains the steps in the user language', async () => {
  const english = load('weixin-bot', { locale: 'en' })
  const [en] = await english.emit('view.data', { view: 'status' })
  assert.equal(en.blocks[0].type, 'heading')
  assert.match(en.blocks[0].text, /WeChat/)
  assert.match(en.blocks[1].text, /Bot Token/)

  const chinese = load('weixin-bot', { locale: 'zh-CN' })
  const [zh] = await chinese.emit('view.data', { view: 'status' })
  assert.match(zh.blocks[0].text, /微信/)
  assert.match(zh.blocks[1].text, /配对/)
})
