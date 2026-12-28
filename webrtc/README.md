# @minivoco/webrtc

```sh
npm install @minivoco/webrtc jssip
```

Make and take MiniVoco calls in the browser.

```ts
import JsSIP from 'jssip'
import { MiniVocoPhone } from '@minivoco/webrtc'

const phone = new MiniVocoPhone({
  jssip: JsSIP,
  // Your server: POST /v1/webrtc/tokens {"identity": "<the signed-in user>"} with your API key.
  fetchToken: () => fetch('/minivoco/token', { method: 'POST' }).then((r) => r.json()),
})
phone.on('incoming', (call) => call.answer())
await phone.start()

const call = phone.call('+37060000000')
call.on('answered', () => console.log('talking'))
call.on('ended', (why) => console.log('ended:', why))
```

- Logins come from your server; the API key never reaches the browser. They refresh before they expire, never in the middle of a call.
- `call.answer()`, `hangup()`, `mute()`, `unmute()`, `hold()`, `resume()`, `sendDigits('12#')`.
- Ring a browser from a call flow with `{"dial": {"to": "client:<identity>"}}`; every browser signed in as that identity rings.

`sample/` is a complete softphone: `MINIVOCO_API_KEY=... MINIVOCO_APPLICATION_ID=... node sample/server.mjs`.

Tested against the MiniVoco switch with Chromium: sign in, an outgoing call answered by the application, and an incoming call answered in the page.
