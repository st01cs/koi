"""D0 only. Package local artifacts, run synthetic service in a temporary GUI domain job."""

import json
import os
import platform
import plistlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

run = subprocess.run
out = Path(tempfile.mkdtemp(prefix="probe-", dir=Path.cwd() / ".audit/d0"))
app = out / "RunnerD0.app"
bin_dir = app / "Contents/MacOS"
bin_dir.mkdir(parents=True)
resources = app / "Contents/Resources"
resources.mkdir()
exe = bin_dir / "runner-d0"
node = bin_dir / "node"
shutil.copy2(Path(os.environ["CARGO_TARGET_DIR"]) / "release" / exe.name, exe)
shutil.copy2(shutil.which("node"), node)
shutil.copy2(Path(__file__).with_name("service.ts"), resources / "service.ts")
identifier = "io.koi.prototype.runnerd0"
(app / "Contents/Info.plist").write_bytes(
    plistlib.dumps(
        dict(
            CFBundleExecutable=exe.name,
            CFBundleIdentifier=identifier,
            CFBundleName="koi Runner D0",
            CFBundlePackageType="APPL",
            CFBundleShortVersionString="0.0.1",
            CFBundleVersion="1",
            LSUIElement=True,
            LSMinimumSystemVersion="14.0",
        )
    )
)
run(["codesign", "--force", "--sign", "-", app], check=True)
run(["codesign", "--verify", "--deep", "--strict", app], check=True)
run(["file", exe, node], check=True)
archive = out / "D0.zip"
run(["ditto", "-c", "-k", "--keepParent", app, archive], check=True)
print(out, platform.mac_ver()[0], "bytes", archive.stat().st_size, flush=True)
manual = "--manual" in sys.argv


def wait_for(test, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if test():
            return
        time.sleep(0.04)
    raise TimeoutError("D0 condition not met; inspect " + str(out))


def status(version=1):
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(2)
        s.connect(str(sock))
        s.sendall(json.dumps(dict(version=version, method="status")).encode() + b"\n")
        return json.loads(s.makefile().readline(2048))


with tempfile.TemporaryDirectory(dir="/tmp", prefix="runner-d0-") as tmp:
    sock = Path(tmp) / "control.sock"
    domain = f"gui/{os.getuid()}"
    label = identifier + "." + out.name
    config = Path(tmp) / "agent.plist"
    config.write_bytes(
        plistlib.dumps(
            dict(
                Label=label,
                RunAtLoad=True,
                ProgramArguments=list(map(str, [node, resources / "service.ts", sock])),
                StandardErrorPath=str(out / "service.log"),
            )
        )
    )
    installed = False

    def start(idle=False):
        global installed
        if idle:
            plist = plistlib.loads(config.read_bytes())
            plist["ProgramArguments"].append("idle")
            config.write_bytes(plistlib.dumps(plist))
        sock.unlink(missing_ok=True)
        run(["launchctl", "bootstrap", domain, config], check=True)
        installed = True
        wait_for(sock.exists)

    def stop():
        global installed
        run(["launchctl", "bootout", domain + "/" + label], check=True)
        installed = False

    def gui(log, idle=False):
        env = dict(D0_SOCKET=str(sock), PATH="/usr/bin:/bin", HOME=os.environ["HOME"])
        if not manual and not idle:
            env["D0_TEST"] = "1"
        return subprocess.Popen([exe], env=env, stderr=log, stdout=log)

    def close(p):
        if p and p.poll() is None:
            p.terminate()
            p.wait(timeout=5)

    process = None
    try:
        start()
        first = status()
        assert first["version"] == 1 and status(99) == {"error": "unsupported"}
        print("IPC, version refusal OK", first["pid"], flush=True)
        log = out / "gui.log"
        with log.open("wb") as fp:
            before = time.monotonic()
            process = gui(fp)
            if manual:
                print("D0 active. Quit D0 from menu or Ctrl+C here.", flush=True)
                process.wait()
            else:

                def seen(text):
                    return text in log.read_text()

                wait_for(lambda: seen("tray=true"))
                print(
                    "tray registration ms",
                    round(1000 * (time.monotonic() - before)),
                    flush=True,
                )
                wait_for(
                    lambda: all(seen("ready=" + v) for v in ["main", "panel", "detail"])
                )
                print(
                    "three React mounts ms",
                    round(1000 * (time.monotonic() - before)),
                    flush=True,
                )
                wait_for(
                    lambda: all(
                        seen(v + " stream-ok") for v in ["main", "panel", "detail"]
                    )
                )
                wait_for(lambda: seen("main theme-ok"))
                for expected in [
                    "rightMenu=4",
                    "accessory=1",
                    "temporaryKeychainRoundtrip=1",
                    "temporaryKeychainDelete=0",
                ]:
                    assert seen(expected), expected
                a = status()
                close(process)
                time.sleep(1)
                b = status()
                assert a["pid"] == b["pid"] and b["seq"] > a["seq"]
                print("GUI exit, service continued", a["seq"], b["seq"], flush=True)
                stop()
                process = gui(fp)
                wait_for(lambda: seen("main offline"))
                start()
                wait_for(
                    lambda: log.read_text()
                    .split("main offline")[-1]
                    .find("main snapshot")
                    >= 0
                )
                wait_for(lambda: status()["seq"] >= 10000, 30)
                wait_for(lambda: seen("main bulk-ok"))
                assert status()["pid"] != a["pid"] and process.poll() is None
                print("recovery and 10000 samples OK", flush=True)
                run(
                    [
                        "ps",
                        "-o",
                        "pid,rss,%cpu,comm",
                        "-p",
                        f"{process.pid},{status()['pid']}",
                    ],
                    check=True,
                )
                close(process)
                stop()
                start(True)
                process = gui(fp, True)
                time.sleep(4)
                assert process.poll() is None and status()["seq"] == 0
                print(
                    "tray-only idle snapshots (RSS KiB, CPU %; excludes WebKit)",
                    flush=True,
                )
                for _ in range(3):
                    run(
                        [
                            "ps",
                            "-o",
                            "pid,rss,%cpu,comm",
                            "-p",
                            f"{process.pid},{status()['pid']}",
                        ],
                        check=True,
                    )
                    time.sleep(1)
    finally:
        try:
            close(process)
        finally:
            if installed:
                stop()
