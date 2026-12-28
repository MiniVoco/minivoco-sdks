// Sample softphone server. It serves the page and gives each browser a
// MiniVoco login. Your API key stays here, never in the browser.
//
//   MINIVOCO_API_KEY=mv_live_... MINIVOCO_APPLICATION_ID=app_... node server.mjs
//   open http://localhost:3000
//
// In your own app, check who the user is before handing out a login, and
// use their user ID as the identity, so you can dial client:<their id>.
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const API = process.env.MINIVOCO_API_URL ?? 'https://api.minivoco.com'
const KEY = process.env.MINIVOCO_API_KEY
const APP = process.env.MINIVOCO_APPLICATION_ID ?? ''
const TOKEN_PATH = process.env.MINIVOCO_TOKEN_PATH ?? '/v1/webrtc/tokens'
if (!KEY) throw new Error('Set MINIVOCO_API_KEY')

const files = {
  '/': ['index.html', 'text/html'],
  '/minivoco-webrtc.js': ['../dist/index.js', 'text/javascript'],
}

http
  .createServer(async (req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/token')) {
      const identity = new URL(req.url, 'http://x').searchParams.get('identity') || 'demo-user'
      const r = await fetch(API + TOKEN_PATH, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        // The older /registration-token endpoint has no identities.
        body: JSON.stringify({ identity: TOKEN_PATH.endsWith('/tokens') ? identity : undefined, ttl_seconds: 3600, application_id: APP || undefined }),
      })
      res.writeHead(r.status, { 'Content-Type': 'application/json' })
      return res.end(await r.text())
    }
    const f = files[req.url.split('?')[0]]
    if (!f) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, { 'Content-Type': f[1] })
    res.end(await readFile(path.join(here, f[0])))
  })
  .listen(Number(process.env.PORT ?? 3000), () => console.log(`Softphone on http://localhost:${process.env.PORT ?? 3000}`))
