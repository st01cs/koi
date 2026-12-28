#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Darwin arm64' ]]
node -e 'if (+process.versions.node.split(".")[0] < 26) throw Error("use Node 26")'
commit=$(git rev-parse --verify HEAD)
stamp=$(date +%s)
export KOI_RUNNER_VERSION="${commit: -6}.${stamp: -6}"
export CARGO_TARGET_DIR="$PWD/.audit/d0/target" MACOSX_DEPLOYMENT_TARGET=14.0
export TAURI_CONFIG='{"productName":"koi Runner Development","identifier":"io.koi.runner.development","build":{"frontendDist":"../preview-dist"}}'
node --input-type=module <<'JS'
import {build} from 'vite'
await build({root:'apps/runner-desktop',define:{__RUNNER_VERSION__:JSON.stringify(process.env.KOI_RUNNER_VERSION)},build:{outDir:'preview-dist'},plugins:[{name:'desktop-entry',transformIndexHtml:{order:'pre',handler:html=>html.replace('main.tsx','preview.tsx').replace('Runner D0','Runner Development')}}]})
JS
pnpm exec esbuild apps/runner/desktop.ts --platform=node --format=esm --bundle --define:__RUNNER_VERSION__="\"$KOI_RUNNER_VERSION\"" --outfile=.audit/desktop/service.mjs
cargo build --manifest-path apps/runner-desktop/src-tauri/Cargo.toml --release --locked --features preview
python3 -E apps/runner-desktop/preview.py "$@"
