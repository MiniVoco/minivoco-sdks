# MiniVoco SDKs

Clients for the [MiniVoco API](https://doc.minivoco.com) in Node.js (TypeScript), Python and Go, generated from the API's OpenAPI document (https://doc.minivoco.com/openapi.json).

| Language | Folder | Package |
| --- | --- | --- |
| Node.js / TypeScript (Node 18+) | `node/` | `@minivoco/node` |
| Python 3.8+ | `python/` | `minivoco` |
| Go 1.21+ | `go/` | `github.com/minivoco/minivoco-sdks/go` |
| Browser calling (WebRTC) | `webrtc/` | `@minivoco/webrtc` (hand-written, uses JsSIP) |

All three have no third-party dependencies and the same shape: `client.<group>.<method>(...)`, for example `client.calls.create(...)`, `client.aiCalls.create(...)`, `client.conferences.updateParticipant(room, callId, {...})`. Errors carry the HTTP status, the API's error `code` and the request ID.

## Regenerate after the API changes

```bash
curl -o openapi.json https://doc.minivoco.com/openapi.json
MINIVOCO_SPEC=openapi.json sh test.sh   # regenerates, builds and tests
sh test.sh                              # builds and tests what is committed
```

Every operation's SDK name comes from `x-sdk` in the spec. Operations whose request body is not JSON are not in the SDKs: the generator names each one it skips, and callers use the REST API for them.

## Go request types

Required fields of request bodies are plain values, optional fields are pointers (`CreateCall{To: "+44…", From: "+44…"}`).

## License

MIT
