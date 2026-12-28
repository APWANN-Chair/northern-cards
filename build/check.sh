#!/usr/bin/env bash
# Runs every test. Used on pull requests (.github/workflows/tests.yml) and as the first step of Cloudflare's builds, so a
# failing test stops the publish. "check.sh worker" runs only the Worker's tests, which need nothing installed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [ "${1:-}" != worker ]; then
  (cd build && PUPPETEER_SKIP_DOWNLOAD=1 npm ci --no-audit --no-fund && node --test)
fi
(cd worker && node --test tests/*.test.mjs)
