"""Package and exercise a development GUI, CLI and temporary per-user job."""

import base64
import hashlib
import json
import os
import plistlib
import shutil
import socket
import uuid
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
unset NODE_OPTIONS NODE_PATH NODE_REPL_EXTERNAL_MODULE
base=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
export KOI_PREVIEW_HOME="${KOI_PREVIEW_HOME:-$HOME/.koi-development}"
exec "$base/../MacOS/node" "$base/service.mjs" "$@"
""")
launcher.chmod(0o755)
for name in ["recover", "keychain", "peer", "guard"]:
    helper = mac / name
    command = ["xcrun", "clang"]
    if name == "peer":
        command.extend(["-framework", "Security", "-framework", "CoreFoundation"])
    if name not in ("peer", "guard"):
        command.extend(
            [
                "-fobjc-arc",
                "-framework",
                "Foundation",
                "-framework",
                "LocalAuthentication" if name == "recover" else "Security",
            ]
        )
    command.extend(
        [
            f"apps/runner-desktop/{name}."
            + ("c" if name in ("peer", "guard") else "m"),
            "-o",
            helper,
        ]
    )
    sp.run(command, check=True)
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
            KoiStoreSchema=9,
            KoiProtocol=1,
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
        for args, code in [
            (["version", "--json"], 0),
            (["help"], 0),
            (
                [
                    "connect",
                    "--server",
                    "https://synthetic.invalid",
                    "--non-interactive",
                ],
                6,
            ),
            (["connect", "--server", "file:///tmp", "--non-interactive"], 2),
            (["open", "--page", "unknown"], 2),
            (["open", "--run", str(uuid.uuid4())], 4),
            (["disconnect", "--connection", "missing", "--non-interactive"], 4),
            (["pause", "--connection", "missing"], 4),
            (["stop", "--now", "--non-interactive"], 6),
            (["approve", "--non-interactive"], 6),
            (["unknown"], 2),
        ]:
            probe = sp.run(
                [launcher, *args],
                env=env,
                stdin=sp.DEVNULL,
                capture_output=True,
                timeout=10,
            )
            assert probe.returncode == code, (args[0], code, probe.returncode)
            if code:
                assert not probe.stdout
        print("CLI noninteractive refusals, destination and exit codes: PASS")
        with socket.socket(socket.AF_UNIX) as outsider:
            outsider.settimeout(4)
            outsider.connect(str(Path(home) / "control.sock"))
            outsider.sendall(
                json.dumps(
                    dict(id=str(uuid.uuid4()), version=1, command="pause")
                ).encode()
                + b"\n"
            )
            assert json.loads(outsider.makefile().readline())["error"] == "DENIED"
            assert cli("status")["paused"] is False
            print("Unbundled client rejected: PASS")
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
                    # Wait through two service polls. The second must not replay the pause.
                    time.sleep(6.6)
                    assert proc.poll() is None
                    lines = (out / "gui.log").read_text().splitlines()
                    assert "unexpected-tray-title" not in lines
                    frames = [
                        base64.b64decode(line.split()[1], validate=True)
                        for line in lines
                        if line.startswith("tray-frame ")
                    ]
                    for i, frame in enumerate(frames):
                        (out / f"koi-{i}.png").write_bytes(frame)
                    if "tray-reduced-motion" in lines:
                        assert len(frames) == 1
                        print("Reduced motion: static koi only")
                    else:
                        assert (
                            len(frames) == 8
                            and frames[0] == frames[-1]
                            and len(set(frames)) >= 5
                        ), len(frames)
                        print(
                            "Native tray: one tail flick on pause, resting frame restored: PASS"
                        )
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=6)
        if not manual:
            assert wait(True) == pid
            assert [
                (e["action"], e["source"], e["outcome"])
                for e in cli("logs")["events"]
                if e["action"] in ("started", "pause")
            ] == [
                ("started", "service", "ok"),
                ("pause", "cli", "failed"),
                ("pause", "gui", "ok"),
            ]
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
    if not manual:
        report = json.loads(
            sp.check_output(
                [launcher, "doctor", "--offline", "--json"], env=env, timeout=10
            )
        )
        assert report["live"] == "unknown" and report["index"]["runs"] == 0
        assert (
            report["audit"]["events"] > 0 and not (Path(home) / "control.sock").exists()
        )
        print("Offline doctor reads counts without restarting service: PASS")
