// @minivoco/webrtc: make and take MiniVoco calls in the browser.
//
//   import JsSIP from 'jssip'
//   import { MiniVocoPhone } from '@minivoco/webrtc'
//
//   const phone = new MiniVocoPhone({
//     jssip: JsSIP,
//     // Your server calls POST /v1/webrtc/tokens with your API key and
//     // returns the result. Never put the API key in the browser.
//     fetchToken: () => fetch('/minivoco/token', { method: 'POST' }).then((r) => r.json()),
//   })
//   phone.on('incoming', (call) => call.answer())
//   await phone.start()
//   const call = phone.call('+37060000000')
//
// The SIP-over-WebSocket work is done by JsSIP (a peer dependency), which
// you pass in, so you control its version.

/** What your server returns: the data of POST /v1/webrtc/tokens (with or without the {data} envelope). */
export interface WebRTCLogin {
  token: string
  sip_username: string
  sip_domain: string
  sip_realm?: string
  wss_url: string
  expires_at: string
  ttl_seconds?: number
  identity?: string
  ice_servers?: Array<{ urls: string | string[] }>
}

export interface PhoneOptions {
  /** The JsSIP module (import JsSIP from 'jssip'). */
  jssip: JsSIPModule
  /** Returns a fresh login from your server. Called at start and before the login expires. */
  fetchToken: () => Promise<WebRTCLogin | { data: WebRTCLogin }>
  /** Plays the other side; one is created if you don't pass it. */
  audioElement?: HTMLAudioElement
  /** STUN/TURN servers; default Google's public STUN. */
  iceServers?: Array<{ urls: string | string[] }>
  /** Shown to the people you call on WebRTC; numbers show your caller ID instead. */
  displayName?: string
  /** Refresh the login when this share of its lifetime has passed (default 0.8). */
  refreshAt?: number
  /**
   * Longest wait for network candidates before a call is placed or answered,
   * in milliseconds, counted from the first candidate (default 3000). The call
   * goes ahead at once when a STUN or TURN candidate arrives.
   */
  iceGatheringTimeoutMs?: number
}

export type PhoneEvent = 'registered' | 'unregistered' | 'incoming' | 'error'
export type CallEvent = 'ringing' | 'answered' | 'ended' | 'failed' | 'held' | 'resumed'
export type CallState = 'ringing' | 'connecting' | 'active' | 'held' | 'ended'

type Listener = (...args: any[]) => void

class Emitter<E extends string> {
  private handlers = new Map<E, Set<Listener>>()
  on(event: E, fn: Listener): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set())
    this.handlers.get(event)!.add(fn)
    return () => this.handlers.get(event)?.delete(fn)
  }
  protected emit(event: E, ...args: unknown[]) {
    for (const fn of this.handlers.get(event) ?? []) {
      try {
        fn(...args)
      } catch (e) {
        console.error('[minivoco] listener failed', e)
      }
    }
  }
}

/** One call, incoming or outgoing. */
export class Call extends Emitter<CallEvent> {
  state: CallState = 'ringing'
  readonly direction: 'incoming' | 'outgoing'
  /** The other side: a number, or a WebRTC identity. */
  readonly remote: string
  /** Why it ended, when it did: hangup, busy, no_answer, rejected, failed... */
  endReason = ''
  private muted = false

  constructor(private session: JsSIPSession, direction: 'incoming' | 'outgoing', private phone: MiniVocoPhone) {
    super()
    this.direction = direction
    this.remote = session.remote_identity?.uri?.user ?? ''
    session.on('progress', () => this.emit('ringing'))
    session.on('accepted', () => {
      this.state = 'active'
      this.emit('answered')
    })
    session.on('ended', (e: { cause?: string }) => this.finish('ended', e?.cause))
    session.on('failed', (e: { cause?: string }) => this.finish('failed', e?.cause))
    session.on('hold', () => {
      this.state = 'held'
      this.emit('held')
    })
    session.on('unhold', () => {
      this.state = 'active'
      this.emit('resumed')
    })
    session.on('peerconnection', (e: { peerconnection: RTCPeerConnection }) => this.phone._attachAudio(e.peerconnection))
    // Browsers can take 40 s to finish gathering on machines with many network
    // interfaces. A public candidate is enough to connect, so stop waiting then,
    // or a short while after the first candidate.
    let iceTimer: ReturnType<typeof setTimeout> | undefined
    let iceDone = false
    session.on('icecandidate', (e: { candidate?: { type?: string; candidate?: string }; ready: () => void }) => {
      if (iceDone) return
      const finish = () => {
        if (iceDone) return
        iceDone = true
        if (iceTimer) clearTimeout(iceTimer)
        e.ready()
      }
      const type = e.candidate?.type ?? / typ (\w+)/.exec(e.candidate?.candidate ?? '')?.[1]
      if (type === 'srflx' || type === 'relay') return finish()
      if (!iceTimer) iceTimer = setTimeout(finish, phone._iceTimeout())
    })
    if (session.connection) this.phone._attachAudio(session.connection)
  }

  private finish(event: 'ended' | 'failed', cause?: string) {
    if (this.state === 'ended') return
    this.state = 'ended'
    this.endReason = normalizeCause(cause)
    this.emit(event, this.endReason)
    this.phone._callFinished(this)
  }

  /** Answer an incoming call. */
  answer() {
    this.state = 'connecting'
    this.session.answer({ mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: this.phone._iceServers() } })
  }

  /** Hang up, or reject a call that is still ringing. */
  hangup() {
    if (this.state !== 'ended') this.session.terminate()
  }

  mute() {
    this.session.mute({ audio: true })
    this.muted = true
  }

  unmute() {
    this.session.unmute({ audio: true })
    this.muted = false
  }

  get isMuted() {
    return this.muted
  }

  /** Put the other side on hold (they hear the hold signal). */
  hold() {
    this.session.hold()
  }

  resume() {
    this.session.unhold()
  }

  /** Press keys: digits, * and #. */
  sendDigits(digits: string) {
    if (!/^[0-9*#A-D]+$/i.test(digits)) throw new Error('sendDigits: use 0-9, *, # or A-D')
    this.session.sendDTMF(digits, { duration: 120, interToneGap: 80 })
  }
}

function normalizeCause(cause?: string): string {
  switch ((cause ?? '').toLowerCase()) {
    case 'bye':
    case 'terminated':
    case '':
      return 'hangup'
    case 'busy':
      return 'busy'
    case 'rejected':
      return 'rejected'
    case 'no answer':
    case 'request timeout':
      return 'no_answer'
    case 'canceled':
      return 'canceled'
    case 'user denied media access':
      return 'microphone_denied'
    default:
      return (cause ?? 'failed').toLowerCase().replace(/\s+/g, '_')
  }
}

/** A browser phone that signs in to MiniVoco and makes and takes calls. */
export class MiniVocoPhone extends Emitter<PhoneEvent> {
  private ua: JsSIPUA | null = null
  private login: WebRTCLogin | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private refreshPending = false
  private calls = new Set<Call>()
  private audio: HTMLAudioElement
  private stopped = true

  constructor(private opts: PhoneOptions) {
    super()
    if (!opts?.jssip || !opts?.fetchToken) throw new Error('MiniVocoPhone: jssip and fetchToken are required')
    this.audio = opts.audioElement ?? MiniVocoPhone.createAudio()
  }

  private static createAudio(): HTMLAudioElement {
    const el = document.createElement('audio')
    el.autoplay = true
    el.style.display = 'none'
    document.body.appendChild(el)
    return el
  }

  /** The identity this browser is signed in as. */
  get identity(): string {
    return this.login?.identity ?? ''
  }

  get registered(): boolean {
    return this.ua?.isRegistered() ?? false
  }

  /** Sign in. Resolves when registered, rejects if the login is refused. */
  async start(): Promise<void> {
    this.stopped = false
    await this.connect()
  }

  /** Sign out and hang up any calls. */
  stop() {
    this.stopped = true
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    for (const c of this.calls) c.hangup()
    this.ua?.stop()
    this.ua = null
  }

  /** Call a number (E.164) or anything your application's answer URL understands. */
  call(to: string): Call {
    if (!this.ua || !this.login) throw new Error('MiniVocoPhone: call start() first')
    const target = to.startsWith('sip:') ? to : `sip:${to}@${this.login.sip_domain}`
    const session = this.ua.call(target, {
      mediaConstraints: { audio: true, video: false },
      pcConfig: { iceServers: this._iceServers() },
      rtcOfferConstraints: { offerToReceiveAudio: true, offerToReceiveVideo: false },
    })
    const call = new Call(session, 'outgoing', this)
    this.calls.add(call)
    return call
  }

  /** @internal */
  _iceTimeout() {
    return this.opts.iceGatheringTimeoutMs ?? 3000
  }

  /** @internal */
  _iceServers() {
    return this.opts.iceServers ?? this.login?.ice_servers ?? [{ urls: 'stun:stun.l.google.com:19302' }]
  }

  /** @internal */
  _attachAudio(pc: RTCPeerConnection) {
    const play = (stream: MediaStream) => {
      this.audio.srcObject = stream
      void this.audio.play?.().catch(() => undefined)
    }
    pc.addEventListener('track', (e: RTCTrackEvent) => {
      if (e.streams?.[0]) play(e.streams[0])
    })
  }

  /** @internal */
  _callFinished(call: Call) {
    this.calls.delete(call)
    if (this.calls.size === 0 && this.refreshPending) void this.refresh()
  }

  private async connect(): Promise<void> {
    const raw = await this.opts.fetchToken()
    const login = 'data' in raw ? raw.data : raw
    if (!login?.token || !login.sip_username || !login.wss_url) throw new Error('MiniVocoPhone: fetchToken returned no login')
    this.login = login
    const J = this.opts.jssip
    const ua = new J.UA({
      sockets: [new J.WebSocketInterface(login.wss_url)],
      uri: `sip:${login.sip_username}@${login.sip_domain}`,
      password: login.token,
      realm: login.sip_realm || login.sip_domain,
      display_name: this.opts.displayName,
      register: true,
      session_timers: false,
      user_agent: 'minivoco-webrtc/1.0.0',
    })
    const old = this.ua
    this.ua = ua
    ua.on('newRTCSession', (e: { originator: string; session: JsSIPSession }) => {
      if (e.originator !== 'remote') return
      const call = new Call(e.session, 'incoming', this)
      this.calls.add(call)
      this.emit('incoming', call)
    })
    ua.on('unregistered', () => this.emit('unregistered'))
    await new Promise<void>((resolve, reject) => {
      ua.on('registered', () => {
        this.emit('registered')
        resolve()
      })
      ua.on('registrationFailed', (e: { cause?: string }) => {
        const err = new Error('MiniVoco sign-in failed: ' + (e?.cause ?? 'unknown'))
        this.emit('error', err)
        reject(err)
      })
      ua.start()
    })
    old?.stop() // swap only once the new login works
    this.scheduleRefresh(login)
  }

  private scheduleRefresh(login: WebRTCLogin) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    const lifetime = new Date(login.expires_at).getTime() - Date.now()
    const delay = Math.max(15_000, lifetime * (this.opts.refreshAt ?? 0.8))
    this.refreshTimer = setTimeout(() => {
      // A new login means a new registration; never in the middle of a call.
      if (this.calls.size > 0) this.refreshPending = true
      else void this.refresh()
    }, delay)
  }

  private async refresh() {
    this.refreshPending = false
    if (this.stopped) return
    try {
      await this.connect()
    } catch (e) {
      this.emit('error', e)
      this.refreshTimer = setTimeout(() => void this.refresh(), 30_000)
    }
  }
}

// --- the part of JsSIP this SDK uses -----------------------------------

export interface JsSIPModule {
  UA: new (config: Record<string, unknown>) => JsSIPUA
  WebSocketInterface: new (url: string) => unknown
}

export interface JsSIPUA {
  start(): void
  stop(): void
  isRegistered(): boolean
  on(event: string, fn: (e: any) => void): void
  call(target: string, options: Record<string, unknown>): JsSIPSession
}

export interface JsSIPSession {
  remote_identity?: { uri?: { user?: string } }
  connection?: RTCPeerConnection
  on(event: string, fn: (e: any) => void): void
  answer(options: Record<string, unknown>): void
  terminate(): void
  mute(options: Record<string, unknown>): void
  unmute(options: Record<string, unknown>): void
  hold(): void
  unhold(): void
  sendDTMF(tones: string, options: Record<string, unknown>): void
}

export default MiniVocoPhone
