"""Package and exercise a development GUI, CLI and temporary per-user job."""

import hashlib
import json
import os
import plistlib
import shutil
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path

out = Path(tempfile.mkdtemp(prefix="preview-", dir=Path.cwd() / ".audit/desktop"))
app = out / "Runner.app"
mac = app / "Contents/MacOS"
mac.mkdir(parents=True)
res = app / "Contents/Resources"
res.mkdir()
gui, node, service = mac / "runner", mac / "node", res / "service.mjs"
shutil.copy2(Path(os.environ["CARGO_TARGET_DIR"]) / "release/runner-d0", gui)
shutil.copy2(shutil.which("node"), node)
shutil.copy2(".audit/desktop/service.mjs", service)
launcher = res / "koi-runner"
launcher.write_text("""#!/bin/sh
set -eu
base=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
export KOI_PREVIEW_HOME="${KOI_PREVIEW_HOME:-$HOME/.koi-development}"
exec "$base/../MacOS/node" "$base/service.mjs" "$@"
""")
launcher.chmod(0o755)
helper = mac / "recover"
sp.run(
    [
        "xcrun",
        "clang",
        "-fobjc-arc",
        "-framework",
        "Foundation",
        "-framework",
        "LocalAuthentication",
        "apps/runner-desktop/recover.m",
        "-o",
        helper,
    ],
    check=True,
)
sp.run(["codesign", "--force", "--sign", "-", helper], check=True)
identifier = "io.koi.runner.development"
(app / "Contents/Info.plist").write_bytes(
    plistlib.dumps(
        dict(
            CFBundleExecutable="runner",
            CFBundleIdentifier=identifier,
            CFBundleName="koi Runner Development",
            CFBundlePackageType="APPL",
            CFBundleShortVersionString="0.0.1",
            CFBundleVersion="1",
            LSUIElement=True,
            LSMinimumSystemVersion="14.0",
        )
    )
)
sp.run(["codesign", "--force", "--sign", "-", app], check=True)
sp.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
archive = out / "Runner.zip"
sp.run(["ditto", "-c", "-k", "--keepParent", app, archive], check=True)
print(archive, hashlib.sha256(archive.read_bytes()).hexdigest(), flush=True)

with tempfile.TemporaryDirectory(dir="/tmp", prefix="koi-preview-") as home:
    env = {**os.environ, "KOI_PREVIEW_HOME": home}

    def cli(method):
        return json.loads(
            sp.check_output([launcher, method], env=env, stderr=sp.DEVNULL, timeout=30)
        )

    def wait(paused):
        for _ in range(60):
            try:
                state = cli("status")
                if state["paused"] is paused:
                    print("status", state, flush=True)
                    return state["pid"]
            except sp.CalledProcessError:
                pass
            time.sleep(0.15)
        raise TimeoutError("No matching status")

    try:
        cli("start")
        pid = wait(False)
        manual = "--manual" in sys.argv
        with (out / "gui.log").open("w") as log:
            proc = sp.Popen(
                [gui],
                env=env if manual else {**env, "KOI_PREVIEW_SMOKE": "1"},
                stderr=log,
            )
            try:
                if manual:
                    proc.wait()
                else:
                    assert wait(True) == pid and proc.poll() is None
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=6)
        if not manual:
            assert wait(True) == pid
            assert [e["action"] for e in cli("logs")["events"]] == ["started", "pause"]
            print("doctor", cli("doctor"))
            cli("restart")
            assert wait(True) != pid
            assert cli("resume")["paused"] is False
            wait(False)
            assert cli("emergency-stop")["mode"] == "stopped"
            assert cli("restart")["mode"] == "stopped"
            assert (
                sp.run([launcher, "resume"], env=env, stderr=sp.DEVNULL).returncode != 0
            )
            assert cli("status")["mode"] == "stopped"
            print("Emergency stop survives restart and refuses resume: PASS")
            print("GUI pause, GUI exit, persistent service restart, CLI resume: PASS")
    finally:
        cli("stop")
