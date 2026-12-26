#!/usr/bin/env python3
"""Exercise a trusted development bundle in a fresh, unpaired home."""

import argparse
import json
import os
import signal
import subprocess as sp
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "apps/runner-desktop"))
from soak import emit, package, service  # noqa: E402


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def drive(app, home, scenario):
    options = dict(
        cwd=home,
        stdin=sp.DEVNULL,
        stderr=sp.DEVNULL,
        env=dict(
            PATH="/usr/bin:/bin",
            HOME=str(home),
            TMPDIR=str(home),
            CFFIXED_USER_HOME=str(home),
            KOI_PREVIEW_HOME=str(home),
        ),
    )
    cli = app / "Contents/Resources/koi-runner"
    command = [app / "Contents/MacOS/node", app / "Contents/Resources/service.mjs"]
    sock = home / "control.sock"

    def call(action, *flags, code=0):
        result = sp.run(
            [cli, action, *flags, "--json"], stdout=sp.PIPE, timeout=10, **options
        )
        emit("cli", action=action, flags=flags, code=result.returncode)
        require(result.returncode == code, f"unexpected exit for {action}")
        if code:
            return
        data = json.loads(result.stdout)
        require(data["schemaVersion"] == 1, "unexpected CLI schema")
        return data

    version = call("version")
    require(
        version["channel"] == "development"
        and version["protocol"] == 1
        and version["name"] == "koi Runner",
        "wrong bundle",
    )
    emit("version", version=version["version"], protocol=version["protocol"])
    with service(command, options, "ready") as (proc, _):

        def status(expected):
            state = call("status")
            require(
                sock.is_socket()
                and sock.stat().st_uid == os.getuid()
                and proc.poll() is None
                and state["pid"] == proc.pid
                and state["accepting"] is False
                and state["mode"] == expected
                and state["paused"] == (expected != "ready")
                and all(
                    state[k] == 0
                    for k in (
                        "connections",
                        "pending",
                        "active",
                        "deliveries",
                        "unknown",
                    )
                ),
                "unexpected instance or intake state",
            )
            emit(
                "status",
                pid=proc.pid,
                mode=expected,
                paused=state["paused"],
                accepting=state["accepting"],
            )

        status("ready")
        emit("doctor", result="READY")
        if scenario == "intake":
            for action, expected in [
                ("pause", "paused"),
                ("resume", "ready"),
                ("emergency-stop", "stopped"),
            ]:
                call(action)
                status(expected)
        if scenario == "offline":
            call("pause")
            status("paused")
    if scenario == "intake":
        with service(command, options, "stopped") as (proc, _):
            status("stopped")
            call("resume", code=1)
            status("stopped")
    require(not sock.exists(), "socket survived shutdown")
    if scenario == "offline":
        report = call("doctor", "--offline")
        require(
            report["live"] == "unknown"
            and report["index"]["runs"] == 0
            and report["audit"]["events"] > 0
            and not sock.exists(),
            "invalid offline report or service restarted",
        )
        emit(
            "offline",
            live=report["live"],
            runs=0,
            events=report["audit"]["events"],
            socket=False,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=["doctor", "intake", "offline"])
    parser.add_argument("app", type=Path)
    args = parser.parse_args()
    app = args.app.resolve(strict=True)
    require(
        sys.platform == "darwin" and os.getuid() != 0 and app.name == "Runner.app",
        "expected macOS development bundle and ordinary user",
    )
    sp.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app], check=True)
    base = ROOT / ".audit/verify-koi-runner"
    base.mkdir(parents=True, exist_ok=True)
    proof = Path(tempfile.mkdtemp(prefix="run-", dir=base)) / "events.jsonl"
    print(proof, flush=True)
    with proof.open("x") as out, redirect_stdout(out):
        emit("begin", scenario=args.scenario, **package(app))
        with tempfile.TemporaryDirectory(prefix="koi-v-", dir="/tmp") as tmp:
            home = Path(tmp).resolve()
            drive(app, home, args.scenario)
        require(not home.exists(), "scratch remains")
        emit("clean", scratchRemoved=True)
    require(proof.stat().st_size > 0, "missing evidence")
    print("PASS CLEAN", args.scenario)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    main()
