import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { MiniVoco, MiniVocoError } from '../dist/index.js'

function mockServer(handler) {
  return new Promise((resolve) => {
    const seen = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, ua: req.headers['user-agent'], idem: req.headers['idempotency-key'], body: body ? JSON.parse(body) : undefined })
        handler(req, res)
      })
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` }))
  })
}

test('calls, path encoding, query, errors, files and 204', async () => {
  const { server, seen, base } = await mockServer((req, res) => {
    if (req.url.startsWith('/v1/calls/bad')) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'X-Request-ID': 'req_1' })
      return res.end(JSON.stringify({ error: { code: 'call_not_found', message: 'call not found' } }))
    }
    if (req.url.endsWith('/download')) { res.writeHead(200, { 'Content-Type': 'audio/wav' }); return res.end(Buffer.from('RIFF')) }
    if (req.method === 'DELETE') { res.writeHead(204); return res.end() }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: { id: 'call_1', status: 'queued' } }))
  })
  try {
    const client = new MiniVoco({ apiKey: 'mv_test_key', baseUrl: base })
    const created = await client.calls.create({ from: '+37052000000', to: '+37060000000', application_id: 'app_1' })
    assert.equal(created.data?.id, 'call_1')
    await client.calls.list({ limit: 5, status: 'completed' })
    await client.conferences.updateParticipant('room a/b', 'call_2', { muted: true })
    await client.insights.report({ from: '2026-11-01', compare: true })
    const audio = await client.recordings.download('rec_1')
    assert.equal(Buffer.from(audio).toString(), 'RIFF')
    assert.equal(await client.applications.delete('app_1'), undefined)
    await assert.rejects(client.calls.get('bad'), (e) => e instanceof MiniVocoError && e.status === 404 && e.code === 'call_not_found' && e.requestId === 'req_1')

    assert.equal(seen[0].method, 'POST')
    assert.equal(seen[0].url, '/v1/calls')
    assert.equal(seen[0].auth, 'Bearer mv_test_key')
    assert.match(seen[0].ua, /^minivoco-node\//)
    assert.deepEqual(seen[0].body, { from: '+37052000000', to: '+37060000000', application_id: 'app_1' })
    assert.equal(seen[1].url, '/v1/calls?limit=5&status=completed')
    assert.equal(seen[2].url, '/v1/conferences/room%20a%2Fb/participants/call_2')
    assert.deepEqual(seen[2].body, { muted: true })
    assert.equal(seen[3].url, '/v1/insights/reports?from=2026-11-01&compare=true')

    await client.calls.redirect('call_1', { actions: [{ say: { text: 'Please hold.' } }] })
    const redirect = seen[seen.length - 1]
    assert.equal(redirect.method, 'POST')
    assert.equal(redirect.url, '/v1/calls/call_1/redirect')
    assert.deepEqual(redirect.body, { actions: [{ say: { text: 'Please hold.' } }] })

    await client.carriers.confirmOrder({ kind: 'order', confirmation_id: 'cnf_1' }, 'key-1')
    const order = seen[seen.length - 1]
    assert.equal(order.url, '/v1/provider-connections/orders/confirm')
    assert.equal(order.idem, 'key-1')
    await client.carriers.create({ provider_type: 'didww', name: 'n', configuration: {} })
    assert.equal(seen[seen.length - 1].idem, undefined)
    await client.resellerCarriers.routeNumber('pcn_1', 'cnm_1', {})
    assert.equal(seen[seen.length - 1].method + seen[seen.length - 1].url, 'PUT/v1/reseller/provider-connections/pcn_1/numbers/cnm_1/carrier-route')
  } finally {
    server.close()
  }
})

test('an API key is required', () => {
  const saved = process.env.MINIVOCO_API_KEY
  delete process.env.MINIVOCO_API_KEY
  assert.throws(() => new MiniVoco({}), /apiKey/)
  process.env.MINIVOCO_API_KEY = saved
})

test('partner report nullable values decode as scalars or null', async () => {
  const { server, base } = await mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url.startsWith('/v1/reseller/reports/capacity?')) {
      return res.end(JSON.stringify({ data: { from: '2026-11-01', to: '2026-12-01', rows: [{ ceiling_concurrent_calls: 7 }, { ceiling_concurrent_calls: null }] } }))
    }
    if (req.url.startsWith('/v1/reseller/reports/usage-customer?')) {
      return res.end(JSON.stringify({ data: { from: '2026-11-01', to: '2026-12-01', dimension: 'customer', rows: [{ mos_average: '3.000' }, { mos_average: null }] } }))
    }
    if (req.url.startsWith('/v1/reseller/reports/contribution?')) {
      return res.end(JSON.stringify({ data: { from: '2026-11-01', to: '2026-12-01', label: 'Contribution, not net profit', excluded_costs: [], rows: [{ contribution: '0.070000' }, { contribution: null }], totals: [] } }))
    }
    if (req.url === '/v1/reseller/report-schedules') {
      return res.end(JSON.stringify({ data: [{ last_run_at: '2026-12-06T14:30:00Z' }, { last_run_at: null }] }))
    }
    res.writeHead(404)
    res.end()
  })
  try {
    const client = new MiniVoco({ apiKey: 'mv_test_key', baseUrl: base })
    const query = { from: '2026-11-01', to: '2026-12-01' }
    assert.deepEqual((await client.partnerReports.capacity(query)).data.rows.map((row) => row.ceiling_concurrent_calls), [7, null])
    assert.deepEqual((await client.partnerReports.usageByCustomer(query)).data.rows.map((row) => row.mos_average), ['3.000', null])
    assert.deepEqual((await client.partnerReports.contribution(query)).data.rows.map((row) => row.contribution), ['0.070000', null])
    assert.deepEqual((await client.partnerReports.schedules()).data.map((schedule) => schedule.last_run_at), ['2026-12-06T14:30:00Z', null])
  } finally {
    server.close()
  }
})
