#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Darwin arm64' ]]
node -e 'if (+process.versions.node.split(".")[0] < 26) throw Error("use Node 26")'
export CARGO_TARGET_DIR="$PWD/.audit/d0/target" MACOSX_DEPLOYMENT_TARGET=14.0
export TAURI_CONFIG='{"productName":"koi Runner Development","identifier":"io.koi.runner.development","build":{"frontendDist":"../preview-dist"}}'
node --input-type=module <<'JS'
import {build} from 'vite'
await build({root:'apps/runner-desktop',build:{outDir:'preview-dist'},plugins:[{name:'desktop-entry',transformIndexHtml:{order:'pre',handler:html=>html.replace('main.tsx','preview.tsx').replace('Runner D0','Runner Development')}}]})
JS
pnpm exec esbuild apps/runner/desktop.ts --platform=node --format=esm --bundle --outfile=.audit/desktop/service.mjs
cargo build --manifest-path apps/runner-desktop/src-tauri/Cargo.toml --release --locked --features preview
python3 apps/runner-desktop/preview.py "$@"
