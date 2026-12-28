import { test } from 'node:test'
import assert from 'node:assert/strict'

// A minimal DOM and a fake JsSIP, enough to drive the SDK.
globalThis.document = { createElement: () => ({ style: {}, play: async () => {} }), body: { appendChild() {} } }
const { MiniVocoPhone } = await import('../dist/index.js')

function fakeJsSIP({ failRegistration = false } = {}) {
  const made = { uas: [], calls: [] }
  class Session {
    constructor(user) { this.handlers = {}; this.remote_identity = { uri: { user } }; this.done = [] }
    on(ev, fn) { (this.handlers[ev] ??= []).push(fn) }
    fire(ev, arg) { for (const fn of this.handlers[ev] ?? []) fn(arg) }
    answer(o) { this.done.push(['answer', o]) }
    terminate() { this.done.push(['terminate']); this.fire('ended', { cause: 'Terminated' }) }
    mute(o) { this.done.push(['mute', o]) }
    unmute(o) { this.done.push(['unmute', o]) }
    hold() { this.done.push(['hold']) }
    unhold() { this.done.push(['unhold']) }
    sendDTMF(t) { this.done.push(['dtmf', t]) }
  }
  class UA {
    constructor(config) { this.config = config; this.handlers = {}; this.stopped = false; made.uas.push(this) }
    on(ev, fn) { (this.handlers[ev] ??= []).push(fn) }
    fire(ev, arg) { for (const fn of this.handlers[ev] ?? []) fn(arg) }
    start() { setTimeout(() => (failRegistration ? this.fire('registrationFailed', { cause: 'Authentication Error' }) : this.fire('registered')), 1) }
    stop() { this.stopped = true }
    isRegistered() { return !failRegistration && !this.stopped }
    call(target, options) { const s = new Session(target); made.calls.push({ target, options, session: s }); return s }
  }
  class WebSocketInterface { constructor(url) { this.url = url } }
  return { module: { UA, WebSocketInterface }, made, Session }
}

const login = { token: 'secret-token', sip_username: 'wrtc_abc', sip_domain: 'webrtc.minivoco.com', sip_realm: 'webrtc.minivoco.com', wss_url: 'wss://webrtc.minivoco.com:7443', identity: 'agent-42', expires_at: new Date(Date.now() + 3600e3).toISOString() }

test('signs in with the login from your server, calls and takes calls', async () => {
  const j = fakeJsSIP()
  let fetched = 0
  const phone = new MiniVocoPhone({ jssip: j.module, fetchToken: async () => { fetched++; return { data: login } } })
  const events = []
  phone.on('registered', () => events.push('registered'))
  await phone.start()
  assert.equal(fetched, 1)
  const cfg = j.made.uas[0].config
  assert.equal(cfg.uri, 'sip:wrtc_abc@webrtc.minivoco.com')
  assert.equal(cfg.password, 'secret-token')
  assert.equal(cfg.realm, 'webrtc.minivoco.com')
  assert.equal(cfg.sockets[0].url, 'wss://webrtc.minivoco.com:7443')
  assert.equal(phone.identity, 'agent-42')
  assert.deepEqual(events, ['registered'])

  const call = phone.call('+37060000000')
  assert.equal(j.made.calls[0].target, 'sip:+37060000000@webrtc.minivoco.com')
  assert.equal(j.made.calls[0].options.mediaConstraints.audio, true)
  const seen = []
  call.on('answered', () => seen.push('answered'))
  call.on('ended', (why) => seen.push('ended:' + why))
  call.session = j.made.calls[0].session
  j.made.calls[0].session.fire('accepted')
  assert.equal(call.state, 'active')
  call.mute(); assert.equal(call.isMuted, true)
  call.sendDigits('12#')
  assert.throws(() => call.sendDigits('12x'), /0-9/)
  call.hangup()
  assert.deepEqual(seen, ['answered', 'ended:hangup'])
  assert.deepEqual(j.made.calls[0].session.done.map((d) => d[0]), ['mute', 'dtmf', 'terminate'])

  // An incoming call.
  let incoming
  phone.on('incoming', (c) => (incoming = c))
  const s = new j.Session('+37052000000')
  j.made.uas[0].fire('newRTCSession', { originator: 'remote', session: s })
  assert.equal(incoming.direction, 'incoming')
  assert.equal(incoming.remote, '+37052000000')
  incoming.answer()
  assert.equal(s.done[0][0], 'answer')
  assert.deepEqual(s.done[0][1].pcConfig.iceServers, [{ urls: 'stun:stun.l.google.com:19302' }])
  s.fire('failed', { cause: 'Busy' })
  assert.equal(incoming.endReason, 'busy')

  phone.stop()
  assert.equal(j.made.uas[0].stopped, true)
})

test('a refused login rejects start()', async () => {
  const j = fakeJsSIP({ failRegistration: true })
  const phone = new MiniVocoPhone({ jssip: j.module, fetchToken: async () => login })
  await assert.rejects(phone.start(), /sign-in failed: Authentication Error/)
})

test('fetchToken must return a login', async () => {
  const j = fakeJsSIP()
  const phone = new MiniVocoPhone({ jssip: j.module, fetchToken: async () => ({}) })
  await assert.rejects(phone.start(), /no login/)
})

test('stops waiting for ICE at a public candidate, or after the timeout', async () => {
  const j = fakeJsSIP()
  const phone = new MiniVocoPhone({ jssip: j.module, fetchToken: async () => login, iceGatheringTimeoutMs: 50 })
  await phone.start()
  const fast = phone.call('+37060000000')
  const s1 = j.made.calls[0].session
  let ready1 = 0
  s1.fire('icecandidate', { candidate: { type: 'host', candidate: 'candidate:1 1 udp 1 192.168.1.5 5000 typ host' }, ready: () => ready1++ })
  assert.equal(ready1, 0)
  s1.fire('icecandidate', { candidate: { candidate: 'candidate:2 1 udp 1 1.2.3.4 6000 typ srflx raddr 192.168.1.5 rport 5000' }, ready: () => ready1++ })
  assert.equal(ready1, 1, 'a STUN candidate is enough')
  s1.fire('icecandidate', { candidate: { type: 'relay' }, ready: () => ready1++ })
  assert.equal(ready1, 1, 'ready is called once')

  phone.call('+37060000001')
  const s2 = j.made.calls[1].session
  let ready2 = 0
  s2.fire('icecandidate', { candidate: { type: 'host' }, ready: () => ready2++ })
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(ready2, 1, 'only host candidates: go ahead after the timeout')
  fast.hangup()
  phone.stop()
})
