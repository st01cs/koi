#!/bin/bash
# Disposable macOS prototype; never installs into /Applications or ~/Library/LaunchAgents.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Darwin arm64' ]] || { echo 'D0 requires Apple Silicon macOS'; exit 1; }
node -e 'if (+process.versions.node.split(".")[0] < 26) throw Error("use Node 26")'
export CARGO_TARGET_DIR="$PWD/.audit/d0/target"
export MACOSX_DEPLOYMENT_TARGET=14.0
pnpm exec vite build apps/runner-desktop
cargo build --manifest-path apps/runner-desktop/src-tauri/Cargo.toml --release --locked
python3 apps/runner-desktop/probe.py "$@"
