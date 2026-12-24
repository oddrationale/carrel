#!/usr/bin/env bash
# Rehearse this commit on a made-up library, against another one: what people and agents are answered may only
# differ where apps/server/test/rehearsal/run.ts says so.
#   scripts/ci/rehearse.sh HEAD^1
# It puts the other commit next to this one with packages of its own, so that neither runs with the other's.
# Wants this checkout's packages installed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base="$(git rev-parse --verify "$1^{commit}")"
tmp="$(mktemp -d)"
trap 'git worktree remove --force "$tmp/base" 2>/dev/null || true; rm -rf "$tmp"' EXIT
git worktree add --quiet --detach "$tmp/base" "$base"

pnpm --filter @carrel/shared build & here=$!
(cd "$tmp/base" && pnpm install --frozen-lockfile --filter '@carrel/server...' && pnpm --filter @carrel/shared build)
wait "$here"

cd apps/server
node --import vite-plus/register test/rehearsal/run.ts --made-up 40 --old "$tmp/base"
