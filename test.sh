#!/bin/sh
# Build and test the three SDKs. Node uses a TypeScript compiler from PATH or TSC.
set -e
cd "$(dirname "$0")"
if [ -n "${MINIVOCO_SPEC:-}" ]; then python3 generate.py "$MINIVOCO_SPEC"; fi
TSC=${TSC:-tsc}
(cd node && rm -rf dist && $TSC -p tsconfig.json && node --test test/*.test.js)
(cd python && python3 -m unittest discover -s tests)
(cd go && gofmt -l . | (! grep .) && go vet ./... && go test ./...)
(cd webrtc && rm -rf dist && $TSC -p tsconfig.json && node --test test/*.test.js)
