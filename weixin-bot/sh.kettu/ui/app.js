// @ts-check
/// <reference path="../../node_modules/@kettuai/plugin-api/index.d.ts" />
/* global kettu, qrcode */

/** @typedef {'idle' | 'qr' | 'done' | 'error'} Phase */

const TEXT = {
  en: {
    title: 'WeChat login',
    subtitle: "Scan with WeChat to get the bot ID and token for a Bot's WeChat connection.",
    generate: 'Generate QR code',
    newQr: 'New QR code',
    retry: 'Try again',
    again: 'Log in again',
    idleSteps: [
      'Tap “Generate QR code” below.',
      'Scan the code with WeChat on your phone and confirm the login.',
      'If WeChat shows a number on your phone, type it here.',
      'Copy the Bot ID, Bot token and API address into the Bot’s WeChat connection.',
    ],
    approved: 'Open WeChat on your phone and scan this code to log in.',
    waiting: 'Waiting for WeChat…',
    scaned: 'Scanned. Confirm the login on your phone.',
    pinLabel: 'Number shown on your phone',
    pinSubmit: 'Continue',
    pinWrong: 'That number did not match. Check the number on your phone and try again.',
    pinHint: 'WeChat shows a number on the phone. Type it here to finish logging in.',
    refreshing: 'The QR code expired. A new one is ready.',
    doneNote: 'Logged in. These three values are all a Bot’s WeChat connection needs.',
    botId: 'Bot ID',
    botToken: 'Bot token',
    apiBase: 'API address',
    tokenHint: 'Click the box to select it all, then copy it. Keep the token private.',
    doneSteps: [
      'Open a Bot in Kettu, then Settings › Entries.',
      'Add WeChat, paste these values and save.',
      'Get a pairing code and send “/pair <code>” to the bot in a WeChat private chat.',
    ],
    qrAlt: 'WeChat login QR code',
    starting: 'Getting a QR code…',
  },
  zh: {
    title: '微信扫码登录',
    subtitle: '用微信扫码，取得连接 Bot 微信入口所需的 Bot ID 和 Token。',
    generate: '生成登录二维码',
    newQr: '换一个二维码',
    retry: '重试',
    again: '重新登录',
    idleSteps: [
      '点击下方的“生成登录二维码”。',
      '用手机微信扫描二维码，并在手机上确认登录。',
      '如果微信在手机上显示了一串数字，在这里输入它。',
      '把 Bot ID、Bot Token 和 API 地址复制到 Bot 的微信入口连接里。',
    ],
    approved: '打开手机微信，扫描二维码登录。',
    waiting: '等待微信扫码…',
    scaned: '已扫码，请在手机上确认登录。',
    pinLabel: '手机上显示的数字',
    pinSubmit: '继续',
    pinWrong: '数字不对，请核对手机上的数字后重试。',
    pinHint: '微信会在手机上显示一串数字，在这里输入即可完成登录。',
    refreshing: '二维码已过期，已生成新的二维码。',
    doneNote: '登录成功。Bot 的微信入口只需要下面三项。',
    botId: 'Bot ID',
    botToken: 'Bot Token',
    apiBase: 'API 地址',
    tokenHint: '点击输入框可全选，然后复制。Token 相当于密码，请不要泄露。',
    doneSteps: [
      '在 Kettu 里打开某个 Bot，进入 设置 › 入口。',
      '添加并连接微信，粘贴上面的三项后保存。',
      '取得配对码，在微信里私聊该 Bot 发送“/pair <配对码>”。',
    ],
    qrAlt: '微信登录二维码',
    starting: '正在获取二维码…',
  },
};

const el = {
  idle: /** @type {HTMLElement} */ (document.getElementById('state-idle')),
  qrState: /** @type {HTMLElement} */ (document.getElementById('state-qr')),
  done: /** @type {HTMLElement} */ (document.getElementById('state-done')),
  error: /** @type {HTMLElement} */ (document.getElementById('state-error')),
  qr: /** @type {HTMLElement} */ (document.getElementById('qr')),
  qrStatus: /** @type {HTMLElement} */ (document.getElementById('qr-status')),
  pinBox: /** @type {HTMLElement} */ (document.getElementById('pin-box')),
  pin: /** @type {HTMLInputElement} */ (document.getElementById('pin')),
  pinError: /** @type {HTMLElement} */ (document.getElementById('pin-error')),
  pinForm: /** @type {HTMLFormElement} */ (document.getElementById('pin-form')),
  errorText: /** @type {HTMLElement} */ (document.getElementById('error-text')),
  doneNote: /** @type {HTMLElement} */ (document.getElementById('done-note')),
  botId: /** @type {HTMLTextAreaElement} */ (document.getElementById('out-bot-id')),
  token: /** @type {HTMLTextAreaElement} */ (document.getElementById('out-token')),
  base: /** @type {HTMLTextAreaElement} */ (document.getElementById('out-base')),
  stepsIdle: /** @type {HTMLElement} */ (document.getElementById('steps-idle')),
  stepsDone: /** @type {HTMLElement} */ (document.getElementById('steps-done')),
  start: /** @type {HTMLButtonElement} */ (document.getElementById('start')),
  restart: /** @type {HTMLButtonElement} */ (document.getElementById('restart')),
  again: /** @type {HTMLButtonElement} */ (document.getElementById('again')),
  retry: /** @type {HTMLButtonElement} */ (document.getElementById('retry')),
  pinSubmit: /** @type {HTMLButtonElement} */ (document.getElementById('pin-submit')),
};

let lang = (typeof kettu !== 'undefined' && kettu.locale ? String(kettu.locale) : navigator.language || 'en')
  .toLowerCase()
  .startsWith('zh')
  ? 'zh'
  : 'en';

/**
 * @typedef {{
 *   phase: Phase
 *   qr: string
 *   qrStatus: 'waiting' | 'scaned' | 'refreshing'
 *   needPin: boolean
 *   pinWrong: boolean
 *   starting: boolean
 *   error: string
 *   botId: string
 *   botToken: string
 *   apiBaseUrl: string
 * }} PageState
 */

/** @type {PageState} */
const state = {
  phase: 'idle',
  qr: '',
  qrStatus: 'waiting',
  needPin: false,
  pinWrong: false,
  starting: false,
  error: '',
  botId: '',
  botToken: '',
  apiBaseUrl: '',
};

/** @param {string} key */
function t(key) {
  return /** @type {Record<string, any>} */ (TEXT[lang])[key];
}

/**
 * Fills an ordered list with localized text nodes.
 * @param {HTMLElement} list
 * @param {string[]} lines
 */
function fillSteps(list, lines) {
  list.replaceChildren()
  for (const line of lines) {
    const item = document.createElement('li')
    item.textContent = line
    list.append(item)
  }
}

function applyStaticText() {
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n')
    if (!key) continue
    const value = t(key)
    if (typeof value === 'string') node.textContent = value
  }
  el.qr.setAttribute('aria-label', t('qrAlt'))
  fillSteps(el.stepsIdle, t('idleSteps'))
  fillSteps(el.stepsDone, t('doneSteps'))
  el.doneNote.textContent = t('doneNote')
  el.pinError.textContent = t('pinWrong')
  document.title = t('title')
}

/** @param {string} text */
function renderQr(text) {
  el.qr.replaceChildren()
  if (!text) return
  /** @type {any} */
  let code
  try {
    const qr = /** @type {any} */ (typeof qrcode === 'function' ? qrcode : undefined)
    if (!qr) return
    code = qr(0, 'M')
    code.addData(text)
    code.make()
  } catch {
    return
  }
  const count = code.getModuleCount()
  const quiet = 2
  const size = count + quiet * 2
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`)
  svg.setAttribute('shape-rendering', 'crispEdges')
  svg.setAttribute('role', 'img')
  let path = ''
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (code.isDark(row, col)) path += `M${col + quiet} ${row + quiet}h1v1h-1z`
    }
  }
  const bg = document.createElementNS(ns, 'rect')
  bg.setAttribute('width', String(size))
  bg.setAttribute('height', String(size))
  bg.setAttribute('fill', '#ffffff')
  const modules = document.createElementNS(ns, 'path')
  modules.setAttribute('d', path)
  modules.setAttribute('fill', '#111111')
  svg.append(bg, modules)
  el.qr.replaceChildren(svg)
}

function fitTextareas() {
  for (const area of [el.botId, el.token, el.base]) {
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight}px`
  }
}

function render() {
  el.idle.hidden = state.phase !== 'idle'
  el.qrState.hidden = state.phase !== 'qr'
  el.done.hidden = state.phase !== 'done'
  el.error.hidden = state.phase !== 'error'

  el.start.disabled = state.starting
  el.restart.disabled = state.starting

  if (state.phase === 'qr') {
    el.qrStatus.classList.toggle('busy', state.qrStatus !== 'scaned')
    el.qrStatus.classList.toggle('good', state.qrStatus === 'scaned')
    el.qrStatus.textContent = state.starting
      ? t('starting')
      : state.qrStatus === 'scaned'
        ? t('scaned')
        : state.qrStatus === 'refreshing'
          ? t('refreshing')
          : t('waiting')
    el.pinBox.hidden = !state.needPin
    el.pinError.hidden = !state.pinWrong
    el.pinSubmit.disabled = state.starting
    if (!state.needPin && document.activeElement === el.pin) el.pin.blur()
  }
  if (state.phase === 'error') el.errorText.textContent = state.error
  if (state.phase === 'done') {
    el.botId.value = state.botId
    el.token.value = state.botToken
    el.base.value = state.apiBaseUrl
    fitTextareas()
  }
}

function requestStart() {
  state.phase = 'qr'
  state.starting = true
  state.qr = ''
  state.qrStatus = 'waiting'
  state.needPin = false
  state.pinWrong = false
  state.error = ''
  el.qr.replaceChildren()
  el.pin.value = ''
  render()
  kettu.postMessage({ type: 'start' })
  // Do not leave the button disabled forever when the script cannot answer.
  setTimeout(() => {
    if (state.starting) {
      state.starting = false
      render()
    }
  }, 40_000)
}

function startOrRestart() {
  requestStart()
}

el.start.addEventListener('click', startOrRestart)
el.restart.addEventListener('click', startOrRestart)
el.again.addEventListener('click', startOrRestart)
el.retry.addEventListener('click', startOrRestart)

el.pinForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const code = el.pin.value.replace(/\D/g, '')
  if (!code) {
    el.pin.focus()
    return
  }
  state.needPin = false
  state.pinWrong = false
  state.qrStatus = 'waiting'
  render()
  kettu.postMessage({ type: 'verify', code })
})

for (const area of [el.botId, el.token, el.base]) {
  area.addEventListener('focus', () => area.select())
  area.addEventListener('click', () => area.select())
}

kettu.onMessage((raw) => {
  if (!raw || typeof raw !== 'object') return
  const message = /** @type {Record<string, any>} */ (raw)
  switch (message.type) {
    case 'idle':
      state.phase = 'idle'
      state.starting = false
      render()
      break
    case 'qr':
      state.phase = 'qr'
      state.starting = false
      state.qr = typeof message.qr === 'string' ? message.qr : ''
      state.qrStatus = message.refreshed ? 'refreshing' : 'waiting'
      state.needPin = false
      state.pinWrong = false
      el.pin.value = ''
      renderQr(state.qr)
      render()
      break
    case 'pin':
      state.starting = false
      if (message.retry) {
        state.pinWrong = true
        if (state.qrStatus === 'refreshing') state.qrStatus = 'waiting'
      }
      state.needPin = true
      render()
      el.pin.focus()
      break
    case 'status':
      state.starting = false
      if (message.status === 'scaned') {
        state.qrStatus = 'scaned'
        state.needPin = false
        state.pinWrong = false
      } else {
        state.qrStatus = 'waiting'
      }
      render()
      break
    case 'done':
      state.phase = 'done'
      state.starting = false
      state.needPin = false
      state.botId = typeof message.botId === 'string' ? message.botId : ''
      state.botToken = typeof message.botToken === 'string' ? message.botToken : ''
      state.apiBaseUrl = typeof message.apiBaseUrl === 'string' ? message.apiBaseUrl : ''
      render()
      break
    case 'error':
      state.phase = 'error'
      state.starting = false
      state.needPin = false
      state.error = typeof message.error === 'string' && message.error ? message.error : 'Error'
      render()
      break
    default:
      break
  }
})

if (typeof kettu.onLocale === 'function') {
  kettu.onLocale((next) => {
    lang = String(next || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
    applyStaticText()
    render()
  })
}

applyStaticText()
document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
render()
renderQr(state.qr)
kettu.postMessage({ type: 'open' })
