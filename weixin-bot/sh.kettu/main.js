// @ts-check

const CHANNEL = 'weixin'
const DEFAULT_API_BASE = 'https://ilinkai.weixin.qq.com'
const ALLOWED_HOST_SUFFIX = '.weixin.qq.com'
// The iLink bot backend identifies the host client by these. Other hosts keep the openclaw-weixin
// version as the first three parts and put their own name after the slash, as the protocol notes.
const APP_ID = 'bot'
const CHANNEL_VERSION = '3.0.0/kettu-weixin-bot-1.0.0'
const CLIENT_VERSION = String((3 << 16) | (0 << 8) | 0)
const BOT_AGENT = 'Kettu/1.0.0'
// The server holds getUpdates up to this long; the fetch outlives it.
const POLL_TIMEOUT_MS = 35_000
const POLL_FETCH_TIMEOUT_MS = 45_000
const QR_POLL_FETCH_TIMEOUT_MS = 42_000
const API_TIMEOUT_MS = 15_000
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
// ret/errcode -14: the account session is stale and the backend pauses it for an hour.
const STALE_TOKEN_CODE = -14
const STALE_TOKEN_PAUSE_MS = 60 * 60_000
const MAX_TEXT_CHARS = 2000
const MAX_QR_REFRESHES = 3
const LOGIN_MAX_MS = 8 * 60_000
const PIN_WAIT_MS = 5 * 60_000
const TYPING_TTL_MS = 12 * 60 * 60_000
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const CONTROL_COMMANDS = new Set(['pair', 'status', 'stop', 'new'])

/**
 * @typedef {{
 *   id: string
 *   gen: number
 *   botId: string
 *   token: string
 *   baseUrl: string
 *   cursor: string
 *   healthy: boolean
 *   retryDelayMs: number
 *   timerId: number | null
 *   knowsRoles: boolean
 *   contexts: Map<string, string>
 *   typing: Map<string, { ticket: string; at: number }>
 * }} Connection
 * @typedef {{
 *   gen: number
 *   frame: string | undefined
 *   qrcode: string
 *   qr: string
 *   pollBase: string
 *   verifyCode: string | null
 *   askedOnce: boolean
 *   pinAsked: boolean
 *   refreshing: boolean
 *   refreshCount: number
 *   startedAt: number
 *   phase: 'wait' | 'scaned' | 'pin'
 *   wake: (() => void) | null
 * }} LoginState
 * @typedef {{ botId: string; botToken: string; baseUrl: string }} CheckedCredentials
 */

/** @type {Map<string, Connection>} Running connections by connection id, one per Bot's WeChat bot. */
const connections = new Map()
let generation = 0

/** @type {LoginState | null} The QR login the plugin page is watching, if any. */
let login = null
let loginGen = 0
/** @type {{ botId: string; botToken: string; apiBaseUrl: string } | null} */
let lastLogin = null
/** @type {{ error: string } | null} */
let lastLoginError = null
let locale = 'en'

class WeixinError extends Error {
  /** @param {string} message @param {number} code @param {number} [ret] */
  constructor(message, code, ret = 0) {
    super(message)
    this.code = code
    this.ret = ret
  }
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** @param {string} text @param {string} secret */
function redact(text, secret) {
  return secret ? text.split(secret).join('<token>') : text
}

/** @param {string} en @param {string} zhText */
function pick(en, zhText) {
  return locale.toLowerCase().startsWith('zh') ? zhText : en
}

async function refreshLocale() {
  try {
    const value = await kettu.call('app.locale')
    if (typeof value === 'string' && value) locale = value
  } catch {
    // Keep the last known language.
  }
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms))
}

// Pure-JS UTF-8 and Base64 helpers (the sandbox has no Web APIs).

/** @param {string} text */
function utf8Encode(text) {
  /** @type {number[]} */
  const out = []
  for (const ch of text) {
    const code = /** @type {number} */ (ch.codePointAt(0))
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      )
    }
  }
  return new Uint8Array(out)
}

/** @param {Uint8Array} bytes */
function base64Encode(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64_CHARS[(n >> 18) & 63] + B64_CHARS[(n >> 12) & 63]
    out += i + 1 < bytes.length ? B64_CHARS[(n >> 6) & 63] : '='
    out += i + 2 < bytes.length ? B64_CHARS[n & 63] : '='
  }
  return out
}

/** @param {string} text */
function base64Utf8(text) {
  return base64Encode(utf8Encode(text))
}

/**
 * A random uint32 as a decimal string, then Base64, for X-WECHAT-UIN.
 */
async function randomWechatUin() {
  let hex = ''
  try {
    hex = String(await kettu.call('random.bytes', 4))
  } catch {
    hex = ''
  }
  let value = 0
  if (/^[0-9a-fA-F]{8}$/.test(hex)) {
    value = parseInt(hex, 16) >>> 0
  } else {
    value = Math.floor(Math.random() * 0xffffffff) >>> 0
  }
  return base64Utf8(String(value))
}

/** @param {string} token */
async function botHeaders(token) {
  return {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    Authorization: `Bearer ${token}`,
    'X-WECHAT-UIN': await randomWechatUin(),
    'iLink-App-Id': APP_ID,
    'iLink-App-ClientVersion': CLIENT_VERSION,
  }
}

async function appHeaders(includeAuthType) {
  /** @type {Record<string, string>} */
  const headers = {
    'iLink-App-Id': APP_ID,
    'iLink-App-ClientVersion': CLIENT_VERSION,
  }
  if (includeAuthType) {
    headers['Content-Type'] = 'application/json'
    headers.AuthorizationType = 'ilink_bot_token'
    headers['X-WECHAT-UIN'] = await randomWechatUin()
  }
  return headers
}

/**
 * Checks that an API address is an https origin the plugin may reach: a subdomain of weixin.qq.com.
 * @param {string} raw
 */
function normalizeBaseUrl(raw) {
  const text = (raw ?? '').trim() || DEFAULT_API_BASE
  const match = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/?$/i.exec(text)
  if (!match) {
    throw new Error(
      pick(
        'The API address must be an https address such as https://ilinkai.weixin.qq.com.',
        'API 地址必须是 https 地址，例如 https://ilinkai.weixin.qq.com。',
      ),
    )
  }
  const host = match[1].toLowerCase()
  if (!host.endsWith(ALLOWED_HOST_SUFFIX) && host !== 'weixin.qq.com') {
    throw new Error(
      pick(
        `The API address must be a weixin.qq.com host, not ${host}.`,
        `API 地址必须是 weixin.qq.com 下的域名，不能是 ${host}。`,
      ),
    )
  }
  return `https://${host}`
}

/** @param {unknown} value */
function cleanToken(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {Record<string, string>} creds
 * @returns {{ ok: true; value: CheckedCredentials } | { ok: false; error: string }}
 */
function checkCredentials(creds) {
  const botId = cleanToken(creds.botId)
  const botToken = cleanToken(creds.botToken)
  const apiBaseUrl = cleanToken(creds.apiBaseUrl)
  if (!botId) {
    return { ok: false, error: pick('Missing WeChat bot ID.', '缺少微信 Bot ID。') }
  }
  if (!botToken) {
    return { ok: false, error: pick('Missing WeChat bot token.', '缺少微信 Bot Token。') }
  }
  if (botId.length > 128 || /\s/.test(botId)) {
    return { ok: false, error: pick('The WeChat bot ID is not valid.', '微信 Bot ID 格式不对。') }
  }
  if (botToken.length > 4096 || /\s/.test(botToken)) {
    return { ok: false, error: pick('The WeChat bot token is not valid.', '微信 Bot Token 格式不对。') }
  }
  try {
    return { ok: true, value: { botId, botToken, baseUrl: normalizeBaseUrl(apiBaseUrl) } }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

/** @param {string} connectionId */
async function readCredentials(connectionId) {
  const creds = await kettu.call('bots.credentials', { channel: CHANNEL, connection: connectionId })
  return checkCredentials(creds ?? {})
}

/** @param {Connection} conn */
function identityOf(conn) {
  return { id: conn.botId, label: conn.botId }
}

/**
 * Parses one JSON answer from the WeChat backend, keeping 64-bit ids as strings.
 * @param {string} body
 */
function parseWeixinJson(body) {
  if (!body.trim()) return {}
  const ids = new Set(['message_id', 'msg_id', 'svr_id'])
  let output = ''
  let index = 0
  while (index < body.length) {
    const ch = body[index]
    if (ch !== '"') {
      output += ch
      index++
      continue
    }
    const start = index
    index++
    let escaped = false
    while (index < body.length) {
      const c = body[index++]
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') break
    }
    const token = body.slice(start, index)
    output += token
    let cursor = index
    while (cursor < body.length && /\s/.test(body[cursor])) cursor++
    if (body[cursor] !== ':') continue
    /** @type {string} */
    let key = ''
    try {
      const parsed = JSON.parse(token)
      if (typeof parsed === 'string') key = parsed
    } catch {
      continue
    }
    if (!ids.has(key)) continue
    output += body.slice(index, cursor + 1)
    cursor++
    while (cursor < body.length && /\s/.test(body[cursor])) output += body[cursor++]
    const numberStart = cursor
    if (body[cursor] === '-') cursor++
    while (cursor < body.length && /\d/.test(body[cursor])) cursor++
    if (cursor > numberStart && !(cursor === numberStart + 1 && body[numberStart] === '-')) {
      output += `"${body.slice(numberStart, cursor)}"`
      index = cursor
    } else {
      index = numberStart
    }
  }
  return JSON.parse(output)
}

/**
 * One HTTPS request to the WeChat backend.
 * @param {string} url
 * @param {{ method: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; secret?: string }} options
 */
async function wxFetch(url, options) {
  let response
  try {
    response = await kettu.call('network.fetch', url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      timeoutMs: options.timeoutMs ?? API_TIMEOUT_MS,
    })
  } catch (error) {
    throw new WeixinError(redact(errorMessage(error), options.secret ?? ''), 0)
  }
  if (response.status < 200 || response.status >= 300) {
    throw new WeixinError(`WeChat HTTP ${response.status}`, response.status)
  }
  return response
}

/**
 * @param {{ baseUrl: string; token: string }} conn
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {number} [timeoutMs]
 */
async function botPost(conn, path, body, timeoutMs) {
  const headers = await botHeaders(conn.token)
  const response = await wxFetch(`${conn.baseUrl}/${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...body,
      base_info: { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT },
    }),
    timeoutMs,
    secret: conn.token,
  })
  /** @type {Record<string, any>} */
  let parsed = {}
  try {
    parsed = parseWeixinJson(response.body)
  } catch {
    throw new WeixinError('WeChat answered text that is not JSON', 0)
  }
  if (!parsed || typeof parsed !== 'object') return {}
  return parsed
}

/** @param {Record<string, any>} parsed */
function businessError(parsed) {
  const ret = typeof parsed.ret === 'number' ? parsed.ret : 0
  const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : 0
  if (ret === 0 && errcode === 0) return null
  return {
    code: ret !== 0 ? ret : errcode,
    message: typeof parsed.errmsg === 'string' && parsed.errmsg ? parsed.errmsg : `WeChat error ${ret || errcode}`,
  }
}

/**
 * @param {string} connectionId
 * @param {import('../../types/index').BotChannelConnectionState} state
 * @param {string | null} [detail]
 * @param {{ identity?: { id: string; label: string }; conflict?: boolean }} [extra]
 */
async function reportStatus(connectionId, state, detail = null, extra = {}) {
  try {
    await kettu.call('bots.channelStatus', {
      channel: CHANNEL,
      connection: connectionId,
      state,
      detail,
      ...(extra.identity ? { identity: extra.identity } : {}),
      ...(extra.conflict ? { conflict: true } : {}),
    })
  } catch (error) {
    console.warn(`Could not report WeChat status: ${errorMessage(error)}`)
  }
}

/** @param {string} connectionId */
async function hostKnowsRoles(connectionId) {
  try {
    const answer = await kettu.call('bots.list', { channel: CHANNEL, connection: connectionId })
    return answer.roles === true
  } catch {
    return false
  }
}

/** @param {Connection} conn */
function contextsFromStorage(conn) {
  return kettu
    .call('storage.get', `contexts:${conn.id}`)
    .then((stored) => {
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return
      for (const [chatId, token] of Object.entries(stored)) {
        if (typeof token === 'string' && token && !conn.contexts.has(chatId)) conn.contexts.set(chatId, token)
      }
    })
    .catch(() => {})
}

/** @param {Connection} conn */
async function rememberContext(conn, chatId, token) {
  if (!token || conn.contexts.get(chatId) === token) return
  conn.contexts.set(chatId, token)
  // Keep the newest 200 chats.
  while (conn.contexts.size > 200) {
    const oldest = conn.contexts.keys().next().value
    if (typeof oldest !== 'string') break
    conn.contexts.delete(oldest)
  }
  const all = Object.fromEntries(conn.contexts)
  await kettu.call('storage.set', `contexts:${conn.id}`, all).catch(() => {})
}

/** @param {Connection} conn */
function clearTimer(conn) {
  if (conn.timerId !== null) {
    clearTimeout(conn.timerId)
    conn.timerId = null
  }
}

/** @param {Connection} conn @param {number} gen */
function isCurrent(conn, gen) {
  return connections.get(conn.id) === conn && conn.gen === gen
}

/** @param {Connection} conn @param {number} gen @param {number} delayMs */
function schedulePoll(conn, gen, delayMs) {
  clearTimer(conn)
  conn.timerId = setTimeout(() => {
    conn.timerId = null
    void pollOnce(conn, gen)
  }, delayMs)
}

/** @param {number} code */
function mediaLabel(code) {
  if (code === 2) return '[图片]'
  if (code === 3) return '[语音]'
  if (code === 4) return '[文件]'
  if (code === 5) return '[视频]'
  return ''
}

/**
 * The text a message carries: its text item, or the transcript of a voice message, or a short
 * label of the media it brings (media bytes are not downloaded).
 * @param {any[] | undefined} items
 */
function bodyFromItems(items) {
  if (!Array.isArray(items)) return ''
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 1 && item.text_item && typeof item.text_item.text === 'string' && item.text_item.text) {
      return item.text_item.text
    }
    if (item.type === 3 && item.voice_item && typeof item.voice_item.text === 'string' && item.voice_item.text) {
      return item.voice_item.text
    }
    const label = mediaLabel(item.type)
    if (label) return label
  }
  return ''
}

/**
 * @param {Connection} conn
 * @param {any} msg
 */
function quotedOf(conn, msg) {
  const items = Array.isArray(msg.item_list) ? msg.item_list : []
  const carrier = items.find((item) => item && item.ref_msg && typeof item.ref_msg === 'object')
  const ref = carrier?.ref_msg
  if (!ref) return null
  const parts = []
  if (typeof ref.title === 'string' && ref.title.trim()) parts.push(ref.title.trim())
  if (ref.message_item) {
    const body = bodyFromItems([ref.message_item])
    if (body) parts.push(body)
  }
  const text = parts.join(' | ').trim()
  return text ? { authorLabel: pick('WeChat message', '微信消息'), text } : null
}

/**
 * The id of a message, from the message itself or its first item.
 * @param {any} msg
 */
function messageIdOf(msg) {
  if (typeof msg.message_id === 'string' && msg.message_id.trim()) return msg.message_id.trim()
  if (typeof msg.message_id === 'number') return String(msg.message_id)
  const items = Array.isArray(msg.item_list) ? msg.item_list : []
  for (const item of items) {
    if (item && typeof item.msg_id === 'string' && item.msg_id.trim()) return item.msg_id.trim()
  }
  return null
}

/** @param {Connection} conn @param {string} chatId @param {string | undefined} contextToken */
async function showTyping(conn, chatId, contextToken) {
  try {
    const cached = conn.typing.get(chatId)
    let ticket = cached && Date.now() - cached.at < TYPING_TTL_MS ? cached.ticket : ''
    if (!ticket) {
      const config = await botPost(
        conn,
        'ilink/bot/getconfig',
        { ilink_user_id: chatId, ...(contextToken ? { context_token: contextToken } : {}) },
        10_000,
      )
      if (config.ret === 0 && typeof config.typing_ticket === 'string' && config.typing_ticket) {
        ticket = config.typing_ticket
        conn.typing.set(chatId, { ticket, at: Date.now() })
      }
    }
    if (!ticket) return
    await botPost(
      conn,
      'ilink/bot/sendtyping',
      { ilink_user_id: chatId, typing_ticket: ticket, status: 1 },
      10_000,
    )
  } catch {
    // A missing typing indicator is never worth an error.
  }
}

/**
 * @param {Connection} conn
 * @param {any} msg
 */
async function handleMessage(conn, msg) {
  if (!msg || typeof msg !== 'object') return
  if (msg.message_state === 1) return
  const sender = typeof msg.from_user_id === 'string' ? msg.from_user_id.trim() : ''
  if (!sender) return
  const fromBot = msg.message_type === 2
  if (fromBot && !conn.knowsRoles) return
  const contextToken = typeof msg.context_token === 'string' ? msg.context_token.trim() : ''
  if (contextToken) await rememberContext(conn, sender, contextToken)
  const text = bodyFromItems(msg.item_list).trim()
  if (!text) return
  const messageId = messageIdOf(msg)
  const dedupTail = messageId ?? `${msg.seq ?? ''}:${msg.create_time_ms ?? ''}:${text}`
  if (!fromBot) void showTyping(conn, sender, contextToken || undefined)
  await kettu.call('bots.inbound', {
    channel: CHANNEL,
    connection: conn.id,
    dedupId: `weixin:${conn.id}:${sender}:${dedupTail}`,
    chatId: sender,
    threadId: null,
    messageId,
    senderId: sender,
    senderLabel: pick('WeChat user', '微信用户'),
    isDirect: true,
    text,
    chatTitle: null,
    quoted: quotedOf(conn, msg),
    role: 'member',
    ...(fromBot ? { fromBot: true } : {}),
  })
}

/**
 * Sends notifyStart / notifyStop without blocking the connection.
 * @param {Connection} conn
 * @param {'start' | 'stop'} kind
 */
function notifyLifecycle(conn, kind) {
  const path = kind === 'start' ? 'ilink/bot/msg/notifystart' : 'ilink/bot/msg/notifystop'
  void botPost(conn, path, {}, 10_000).catch(() => {})
}

/** @param {Connection} conn @param {number} gen */
async function pollOnce(conn, gen) {
  if (!isCurrent(conn, gen)) return
  try {
    const answer = await botPost(
      conn,
      'ilink/bot/getupdates',
      { get_updates_buf: conn.cursor },
      POLL_FETCH_TIMEOUT_MS,
    )
    if (!isCurrent(conn, gen)) return
    const failure = businessError(answer)
    if (failure) {
      if (failure.code === STALE_TOKEN_CODE) {
        conn.healthy = false
        await reportStatus(
          conn.id,
          'reconnecting',
          pick(
            'The WeChat session is stale and paused for an hour.',
            '微信会话已过期，暂停一小时后自动重试。',
          ),
        )
        schedulePoll(conn, gen, STALE_TOKEN_PAUSE_MS)
        return
      }
      throw new WeixinError(failure.message, 0, failure.code)
    }

    conn.retryDelayMs = RETRY_MIN_MS
    if (!conn.healthy) {
      conn.healthy = true
      conn.knowsRoles = await hostKnowsRoles(conn.id)
      if (!isCurrent(conn, gen)) return
      await reportStatus(conn.id, 'connected', null, { identity: identityOf(conn) })
      notifyLifecycle(conn, 'start')
    }

    if (
      typeof answer.get_updates_buf === 'string' &&
      answer.get_updates_buf !== '' &&
      answer.get_updates_buf !== conn.cursor
    ) {
      conn.cursor = answer.get_updates_buf
      await kettu.call('storage.set', `cursor:${conn.id}`, conn.cursor).catch(() => {})
    }
    const msgs = Array.isArray(answer.msgs) ? answer.msgs : []
    for (const msg of msgs) {
      if (!isCurrent(conn, gen)) return
      try {
        await handleMessage(conn, msg)
      } catch (error) {
        console.warn(`WeChat message not delivered: ${errorMessage(error)}`)
      }
    }
    if (isCurrent(conn, gen)) schedulePoll(conn, gen, 50)
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    const msg = errorMessage(error)
    const code = error instanceof WeixinError ? error.code : 0
    if (/tim(?:e|ed) ?out|deadline/i.test(msg)) {
      // The long poll outlived our fetch limit; nothing is wrong with the connection.
      schedulePoll(conn, gen, 50)
      return
    }
    if (code === 401 || code === 403) {
      connections.delete(conn.id)
      await reportStatus(
        conn.id,
        'error',
        pick(
          'WeChat refused the bot token. Scan again and update the connection.',
          '微信拒绝了这个 Bot Token，请重新扫码并更新连接。',
        ),
      )
      return
    }
    conn.healthy = false
    console.warn(`WeChat poll error: ${redact(msg, conn.token)}`)
    await reportStatus(conn.id, 'reconnecting', redact(msg, conn.token))
    const delay = conn.retryDelayMs
    conn.retryDelayMs = Math.min(RETRY_MAX_MS, conn.retryDelayMs * 2)
    schedulePoll(conn, gen, delay)
  }
}

/** @param {import('../../types/index').BotChannelConnectionRef} ref */
async function startConnection(ref) {
  stopConnection(ref.id)
  const checked = await readCredentials(ref.id).catch(() => ({
    ok: /** @type {const} */ (false),
    error: pick('Could not read the WeChat credentials.', '读取不到微信凭据。'),
  }))
  if (!checked.ok) {
    await reportStatus(ref.id, 'error', checked.error)
    return
  }
  const { botId, botToken, baseUrl } = checked.value
  /** @type {Connection} */
  const conn = {
    id: ref.id,
    gen: ++generation,
    botId,
    token: botToken,
    baseUrl,
    cursor: '',
    healthy: false,
    retryDelayMs: RETRY_MIN_MS,
    timerId: null,
    knowsRoles: false,
    contexts: new Map(),
    typing: new Map(),
  }
  connections.set(conn.id, conn)
  const stored = await kettu.call('storage.get', `cursor:${conn.id}`).catch(() => null)
  if (typeof stored === 'string' && stored) conn.cursor = stored
  await contextsFromStorage(conn)
  if (connections.get(conn.id) !== conn) return
  await reportStatus(conn.id, 'connecting', null)
  schedulePoll(conn, conn.gen, 10)
}

/** @param {string} connectionId */
function stopConnection(connectionId) {
  const conn = connections.get(connectionId)
  if (!conn) return
  clearTimer(conn)
  connections.delete(connectionId)
  notifyLifecycle(conn, 'stop')
}

/**
 * The running connection for a reply, or a temporary one built from the kept credentials.
 * @param {string} connectionId
 * @returns {Promise<Connection>}
 */
async function connectionFor(connectionId) {
  const live = connections.get(connectionId)
  if (live) return live
  const checked = await readCredentials(connectionId)
  if (!checked.ok) throw new Error(checked.error)
  const { botId, botToken, baseUrl } = checked.value
  /** @type {Connection} */
  const conn = {
    id: connectionId,
    gen: 0,
    botId,
    token: botToken,
    baseUrl,
    cursor: '',
    healthy: false,
    retryDelayMs: RETRY_MIN_MS,
    timerId: null,
    knowsRoles: true,
    contexts: new Map(),
    typing: new Map(),
  }
  await contextsFromStorage(conn)
  return conn
}

/** @param {any} payload */
function composeText(payload) {
  const header = payload.title ? `${payload.title}\n` : ''
  const footer = payload.meta ? `\n\n${payload.meta}` : ''
  return `${header}${payload.body ?? ''}${footer}`.trim()
}

// --- Splitting long replies without cutting through an emoji (the sandbox has no Intl.Segmenter).

/** @param {number} code */
function continuesCharacter(code) {
  return (
    code === 0x200d ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0x1f3fb && code <= 0x1f3ff) ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xe0020 && code <= 0xe007f)
  )
}

/** @param {string} text @param {number} at */
function splitsSurrogatePair(text, at) {
  const before = text.charCodeAt(at - 1)
  const after = text.charCodeAt(at)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/** @param {string} text @param {number} at */
function splitsEmoji(text, at) {
  if (splitsSurrogatePair(text, at)) return true
  if (text.charCodeAt(at - 1) === 0x200d) return true
  const next = text.codePointAt(at) ?? 0
  if (continuesCharacter(next)) return true
  if (next < 0x1f1e6 || next > 0x1f1ff) return false
  let indicators = 0
  for (let i = at - 2; i >= 0; i -= 2) {
    const code = text.codePointAt(i) ?? 0
    if (code < 0x1f1e6 || code > 0x1f1ff) break
    indicators++
  }
  return indicators % 2 === 1
}

/** @param {string} text @param {number} max */
function hardCut(text, max) {
  let cut = max
  while (cut > 0 && splitsEmoji(text, cut)) cut--
  if (cut > 0) return cut
  return splitsSurrogatePair(text, max) ? max - 1 : max
}

/** @param {string} text @param {number} max */
function cutPoint(text, max) {
  const paragraph = text.lastIndexOf('\n\n', max - 2) + 2
  if (paragraph >= max * 0.4) return paragraph
  const line = text.lastIndexOf('\n', max - 1) + 1
  if (line >= max * 0.4) return line
  return hardCut(text, max)
}

/** @param {string} text @param {number} maxChars */
function splitChunks(text, maxChars) {
  if (text.length <= maxChars) return [text]
  /** @type {string[]} */
  const chunks = []
  let rest = text
  while (rest.length > maxChars) {
    const cut = cutPoint(rest, maxChars)
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  chunks.push(rest)
  const parts = chunks.filter((chunk) => chunk.trim() !== '')
  return parts.length > 0 ? parts : ['']
}

/**
 * Sends a text as one or more WeChat messages and gives the id of the first.
 * @param {Connection} conn
 * @param {string} chatId
 * @param {any} payload
 */
async function sendText(conn, chatId, payload) {
  const full = composeText(payload)
  const parts = full ? splitChunks(full, MAX_TEXT_CHARS) : []
  const contextToken = conn.contexts.get(chatId) ?? ''
  /** @type {string | undefined} */
  let first
  for (const part of parts) {
    const clientId = `kettu-${String(await kettu.call('random.bytes', 8)).slice(0, 32)}`
    if (first === undefined) first = clientId
    const answer = await botPost(
      conn,
      'ilink/bot/sendmessage',
      {
        msg: {
          from_user_id: '',
          to_user_id: chatId,
          client_id: clientId,
          message_type: 2,
          message_state: 2,
          item_list: [{ type: 1, text_item: { text: part } }],
          ...(contextToken ? { context_token: contextToken } : {}),
        },
      },
      API_TIMEOUT_MS,
    )
    const failure = businessError(answer)
    if (failure) throw new WeixinError(failure.message, 0, failure.code)
    if (first === clientId && answer.message_id !== undefined && answer.message_id !== null) {
      first = String(answer.message_id)
    }
  }
  return first
}

// --- QR login shown on the plugin's page

/** @param {string | undefined} frame @param {unknown} message */
async function postToPage(frame, message) {
  try {
    const to = frame ? { frame } : { view: 'login' }
    await kettu.call('ui.postMessage', message, to)
  } catch (error) {
    console.warn(`Could not tell the login page: ${errorMessage(error)}`)
  }
}

async function requestQrCode() {
  const headers = await appHeaders(true)
  const response = await wxFetch(`${DEFAULT_API_BASE}/ilink/bot/get_bot_qrcode?bot_type=3`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ local_token_list: [] }),
    timeoutMs: API_TIMEOUT_MS,
  })
  /** @type {Record<string, any>} */
  let parsed = {}
  try {
    parsed = JSON.parse(response.body)
  } catch {
    // Handled below.
  }
  const qrcode = typeof parsed.qrcode === 'string' ? parsed.qrcode : ''
  const qr = typeof parsed.qrcode_img_content === 'string' ? parsed.qrcode_img_content : ''
  if (!qrcode || !qr) {
    throw new Error(pick('WeChat did not return a login QR code.', '微信没有返回登录二维码。'))
  }
  return { qrcode, qr }
}

/** @param {LoginState} state */
async function pollQrStatus(state) {
  const headers = await appHeaders(false)
  const query =
    `qrcode=${encodeURIComponent(state.qrcode)}` +
    (state.verifyCode ? `&verify_code=${encodeURIComponent(state.verifyCode)}` : '')
  try {
    const response = await wxFetch(`${state.pollBase}/ilink/bot/get_qrcode_status?${query}`, {
      method: 'GET',
      headers,
      timeoutMs: QR_POLL_FETCH_TIMEOUT_MS,
    })
    const parsed = JSON.parse(response.body)
    return parsed && typeof parsed === 'object' ? parsed : { status: 'wait' }
  } catch {
    // Timeouts and network blips while waiting are normal for this long poll.
    return { status: 'wait', retry: true }
  }
}

/** @param {LoginState} state */
function waitForPin(state) {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (state.wake === finish) state.wake = null
      resolve(undefined)
    }
    const timer = setTimeout(finish, PIN_WAIT_MS)
    state.wake = finish
  })
}

/** @param {LoginState} state @param {string} message */
async function failLogin(state, message) {
  if (login !== state) return
  login = null
  lastLoginError = { error: message }
  await postToPage(state.frame, { type: 'error', error: message })
}

/** @param {LoginState} state */
async function issueQr(state) {
  const { qrcode, qr } = await requestQrCode()
  state.qrcode = qrcode
  state.qr = qr
  state.pollBase = DEFAULT_API_BASE
  state.verifyCode = null
  state.askedOnce = false
  state.pinAsked = false
  state.phase = 'wait'
}

/** @param {LoginState} state */
async function runLogin(state) {
  try {
    while (login === state && state.gen === loginGen) {
      if (Date.now() - state.startedAt > LOGIN_MAX_MS) {
        await failLogin(
          state,
          pick('The login timed out. Please start again.', '登录超时，请重新开始。'),
        )
        return
      }
      if (state.pinAsked && !state.verifyCode) {
        await waitForPin(state)
        if (login !== state || state.gen !== loginGen) return
        if (!state.verifyCode) {
          await failLogin(
            state,
            pick('The PIN was not entered in time.', '没有及时输入手机上的数字。'),
          )
          return
        }
      }
      const result = await pollQrStatus(state)
      if (login !== state || state.gen !== loginGen) return
      const status = typeof result.status === 'string' ? result.status : 'wait'

      if (status.includes('need_verifycode')) {
        // The previous digit did not work (or none was given yet): ask the page for the phone PIN.
        state.verifyCode = null
        state.pinAsked = true
        state.phase = 'pin'
        await postToPage(state.frame, { type: 'pin', retry: state.askedOnce })
        state.askedOnce = true
        continue
      }
      if (status === 'scaned') {
        state.verifyCode = null
        state.pinAsked = false
        state.phase = 'scaned'
        await postToPage(state.frame, { type: 'status', status: 'scaned' })
        continue
      }
      if (status === 'scaned_but_redirect') {
        const host = typeof result.redirect_host === 'string' ? result.redirect_host.trim() : ''
        if (host && !host.includes('/') && !host.includes(':')) {
          try {
            state.pollBase = normalizeBaseUrl(`https://${host}`)
          } catch {
            // Keep polling the current host when the redirect is not one we may reach.
          }
        }
        state.verifyCode = null
        state.pinAsked = false
        state.phase = 'scaned'
        await postToPage(state.frame, { type: 'status', status: 'scaned' })
        continue
      }
      if (status === 'confirmed') {
        const botToken = typeof result.bot_token === 'string' ? result.bot_token.trim() : ''
        const botId = typeof result.ilink_bot_id === 'string' ? result.ilink_bot_id.trim() : ''
        if (!botToken || !botId) {
          await failLogin(
            state,
            pick(
              'WeChat confirmed the login but returned no credentials.',
              '微信确认了登录，但没有返回凭证。',
            ),
          )
          return
        }
        let apiBaseUrl = DEFAULT_API_BASE
        if (typeof result.baseurl === 'string' && result.baseurl.trim()) {
          try {
            apiBaseUrl = normalizeBaseUrl(result.baseurl)
          } catch (error) {
            await failLogin(state, errorMessage(error))
            return
          }
        }
        lastLogin = { botId, botToken, apiBaseUrl }
        lastLoginError = null
        login = null
        await postToPage(state.frame, {
          type: 'done',
          botId,
          botToken,
          apiBaseUrl,
        })
        return
      }
      if (status === 'expired' || status === 'verify_code_blocked') {
        state.verifyCode = null
        state.pinAsked = false
        state.askedOnce = false
        state.refreshCount++
        if (state.refreshCount > MAX_QR_REFRESHES) {
          await failLogin(
            state,
            pick('The QR code expired. Please start again.', '二维码已过期，请重新开始。'),
          )
          return
        }
        try {
          await issueQr(state)
          await postToPage(state.frame, { type: 'qr', qr: state.qr, refreshed: true })
        } catch (error) {
          await failLogin(state, errorMessage(error))
          return
        }
        continue
      }
      if (status === 'binded_redirect') {
        await failLogin(
          state,
          pick(
            'This WeChat bot is already bound to another client.',
            '这个微信 Bot 已经绑定到其他客户端了。',
          ),
        )
        return
      }
      // wait, or a status we do not know yet: keep polling.
      if (result.retry) await sleep(2000)
      if (state.phase !== 'wait') {
        state.phase = 'wait'
        await postToPage(state.frame, { type: 'status', status: 'wait' })
      }
    }
  } catch (error) {
    if (login === state) {
      await failLogin(state, errorMessage(error))
    }
  }
}

kettu.on('ui.message', async ({ message, frame, locale: pageLocale }) => {
  if (typeof pageLocale === 'string' && pageLocale) locale = pageLocale
  if (!message || typeof message !== 'object') return
  const kind = /** @type {any} */ (message).type
  if (kind === 'open') {
    if (login) {
      await postToPage(frame, { type: 'qr', qr: login.qr, status: login.phase })
      if (login.pinAsked) await postToPage(frame, { type: 'pin', retry: login.askedOnce })
    } else if (lastLogin) {
      await postToPage(frame, { type: 'done', ...lastLogin })
    } else if (lastLoginError) {
      await postToPage(frame, { type: 'error', error: lastLoginError.error })
    } else {
      await postToPage(frame, { type: 'idle' })
    }
    return
  }
  if (kind === 'start') {
    if (login?.wake) login.wake()
    const state = {
      gen: ++loginGen,
      frame,
      qrcode: '',
      qr: '',
      pollBase: DEFAULT_API_BASE,
      verifyCode: null,
      askedOnce: false,
      pinAsked: false,
      refreshing: false,
      refreshCount: 0,
      startedAt: Date.now(),
      phase: 'wait',
      wake: null,
    }
    login = state
    lastLoginError = null
    try {
      await issueQr(state)
    } catch (error) {
      await failLogin(state, errorMessage(error))
      return
    }
    if (login !== state) return
    await postToPage(frame, { type: 'qr', qr: state.qr })
    void runLogin(state)
    return
  }
  if (kind === 'verify') {
    const code = typeof /** @type {any} */ (message).code === 'string' ? /** @type {any} */ (message).code.trim() : ''
    if (!login || !/^\d{1,12}$/.test(code)) return
    login.verifyCode = code
    login.pinAsked = false
    login.phase = 'scaned'
    if (login.wake) login.wake()
  }
})

// --- Bot channel hooks

kettu.on('botChannel.start', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return
  if (!connection) {
    console.warn('WeChat channel started without a connection; this Kettu is too old for the plugin')
    return
  }
  await startConnection(connection)
})

kettu.on('botChannel.stop', async ({ channel, connection }) => {
  if (channel !== CHANNEL || !connection) return
  stopConnection(connection)
  await reportStatus(connection, 'off', null)
})

kettu.on('botChannel.test', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return undefined
  if (!connection) return { ok: false, error: 'Update Kettu to connect a WeChat bot to a Bot.' }
  const checked = await readCredentials(connection.id).catch(() => ({
    ok: /** @type {const} */ (false),
    error: pick('Could not read the WeChat credentials.', '读取不到微信凭据。'),
  }))
  if (!checked.ok) return { ok: false, error: checked.error }
  return { ok: true, identity: { id: checked.value.botId, label: checked.value.botId } }
})

kettu.on('botChannel.reply', async (event) => {
  if (event.channel !== CHANNEL) return
  if (!event.connection) throw new Error('No WeChat connection to reply on')
  const conn = await connectionFor(event.connection)
  await sendText(conn, event.chatId, event.payload)
})

kettu.on('botChannel.send', async (event) => {
  if (event.channel !== CHANNEL) return undefined
  if (!event.connection) return { ok: false, error: 'No WeChat connection to send on' }
  try {
    const conn = await connectionFor(event.connection)
    const messageId = await sendText(conn, event.chatId, event.payload)
    return { ok: true, ...(messageId ? { messageId } : {}) }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

// --- Fallback view for clients that do not draw custom pages

kettu.on('view.data', async () => {
  await refreshLocale()
  return {
    blocks: [
      {
        type: 'heading',
        text: pick('Connect a WeChat bot', '连接微信 Bot'),
        level: 2,
        icon: 'comment',
      },
      {
        type: 'text',
        text: pick(
          'Open this plugin page in the desktop app or the web app to scan the WeChat QR code and get the **Bot ID**, **Bot Token** and **API address**.\n\n1. In a Bot, open **Settings › Entries** and add **WeChat**.\n2. Paste the three values from the login page and save.\n3. Get a pairing code there and send `/pair <code>` to the bot in a WeChat private chat.\n\nOnly private chats are supported. Images, files and videos are not downloaded; a voice message uses its transcript when WeChat provides one.',
          '请在桌面端或网页版的 Kettu 中打开本插件页，用微信扫码登录，取得 **Bot ID**、**Bot Token** 和 **API 地址**。\n\n1. 打开某个 Bot 的 **设置 › 入口**，添加并连接 **微信**。\n2. 把登录页上的三项填入并保存。\n3. 在那里取得绑定码，在微信里私聊该 Bot 发送 `/pair <配对码>`。\n\n目前只支持私聊。图片、文件和视频不会下载；语音消息优先使用微信提供的转写文字。',
        ),
      },
    ],
  }
})
