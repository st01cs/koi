"""D14 / AC-DESK-46 partial. Run on a trusted macOS Runner.app build.

python3 apps/runner-desktop/soak.py path/to/Runner.app
python3 apps/runner-desktop/soak.py path/to/Runner.app --seconds 259200 --interval 60

Capture stdout as JSONL under .audit/desktop. Only a final complete record
means the probes finished. No GUI, launchd, pairing, tasks or model calls.
CPU includes service-side status handling, excludes CLI and helper processes.
Startup includes CLI polling. RSS is not physical footprint or proof of a leak.
"""

import argparse
import hashlib
import json
import os
import platform
import signal
import subprocess as sp
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from time import monotonic


def emit(event, **fields):
    print(json.dumps(dict(event=event, unix_s=time.time(), **fields)), flush=True)


def package(app):
    digest = hashlib.sha256()
    size = 0
    for path in sorted(app.rglob("*")):
        if path.is_symlink():
            raise ValueError("Expected self-contained preview package")
        if path.is_file():
            length = path.stat().st_size
            size += length
            digest.update(os.fsencode(path.relative_to(app)) + b"\0")
            digest.update(length.to_bytes(8, "big"))
            with path.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
    return dict(tree_sha256=digest.hexdigest(), unpacked_bytes=size)


@contextmanager
def service(command, options, mode):
    start = monotonic()
    proc = sp.Popen([*command, "serve"], stdout=sp.DEVNULL, **options)

    def check(action, expected):
        if proc.poll() is not None:
            raise RuntimeError(f"unexpected service exit {proc.returncode}")
        before = monotonic()
        result = sp.run([*command, action], stdout=sp.PIPE, timeout=5, **options)
        elapsed = (monotonic() - before) * 1000
        result.check_returncode()
        state = json.loads(result.stdout)
        if (
            state["pid"] != proc.pid
            or state["mode"] != expected
            or state["paused"] != (expected != "ready")
            or state["connections"] != 0
            or state["pending"] != 0
            or state.get("active", 0) != 0
        ):
            raise RuntimeError(f"unexpected state after {action}, expected {expected}")
        return round(elapsed, 2)

    try:
        while True:
            try:
                check("status", mode)
                break
            except sp.CalledProcessError:
                if monotonic() - start >= 10:
                    raise TimeoutError("service not ready") from None
                time.sleep(0.1)
        emit(
            "started",
            pid=proc.pid,
            mode=mode,
            start_to_status_ms=round((monotonic() - start) * 1000, 2),
        )
        yield proc, check
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise


def observe(pid, check, seconds, interval, home):
    last, last_wall = monotonic(), time.time()
    peak = 0
    count = 0
    while True:
        latency = check("status", "ready")
        rss, cpu = sp.check_output(
            ["/bin/ps", "-p", str(pid), "-o", "rss=,time="], text=True, timeout=5
        ).split()
        # Darwin ps reports cumulative CPU in minutes:seconds.centiseconds.
        minutes, sec = cpu.split(":")
        ticks = int(minutes) * 60 + float(sec)
        now = monotonic()
        wall = time.time()
        memory = int(rss) * 1024
        if not count:
            first_cpu, first_rss, start = ticks, memory, now
        elif max(now - last, wall - last_wall) > interval + 10:
            raise RuntimeError("sampling gap, possible host sleep")
        last, last_wall = now, wall
        count += 1
        peak = max(peak, memory)
        elapsed = now - start
        emit(
            "sample",
            seconds=round(elapsed, 3),
            rss_bytes=memory,
            cpu_s=ticks,
            status_ms=latency,
            home_bytes=sum(p.stat().st_size for p in home.rglob("*") if p.is_file()),
        )
        if elapsed >= seconds:
            break
        time.sleep(min(interval, seconds - elapsed))
    emit(
        "observed",
        samples=count,
        seconds=elapsed,
        peak_rss_bytes=peak,
        rss_change_bytes=memory - first_rss,
        single_core_pct=100 * (ticks - first_cpu) / elapsed,
        cpu_resolution_pct=1 / elapsed,
    )


def run(args, home):
    app = args.app.resolve(strict=True)
    command = [app / "Contents/MacOS/node", app / "Contents/Resources/service.mjs"]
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
    identity = package(app)
    emit(
        "begin",
        **identity,
        macos=platform.mac_ver()[0],
        arch=platform.machine(),
        model=sp.check_output(
            ["/usr/sbin/sysctl", "-n", "hw.model"], text=True
        ).strip(),
        cores=os.cpu_count(),
        load=os.getloadavg(),
        seconds=args.seconds,
        interval=args.interval,
    )
    for initial, action, saved in [
        ("ready", "pause", "paused"),
        ("paused", "emergency-stop", "stopped"),
    ]:
        with service(command, options, initial) as (proc, check):
            if initial == "ready":
                observe(proc.pid, check, args.seconds, args.interval, home)
            else:
                check("resume", "ready")
            latency = check(action, saved)
            proc.kill()
            if proc.wait(timeout=5) != -signal.SIGKILL:
                raise RuntimeError("unexpected exit before crash injection")
            emit("killed", pid=proc.pid, saved=saved, action_ms=latency)
    with service(command, options, "stopped") as (proc, check):
        try:
            check("resume", "ready")
        except sp.CalledProcessError as error:
            if error.returncode <= 0:
                raise
            check("status", "stopped")
            emit("resume_rejected", code=error.returncode)
        else:
            raise RuntimeError("resume bypassed emergency stop")
    # Independent fresh home so long observations cannot age out crash evidence.
    crash_home = home / "loop"
    crash_home.mkdir(mode=0o700)
    options["env"]["KOI_PREVIEW_HOME"] = str(crash_home)
    for index in range(6):
        with service(command, options, "ready") as (proc, check):
            status = json.loads(
                sp.check_output([*command, "status"], timeout=5, **options)
            )
            if status["blocked"] != (index == 5) or status["accepting"]:
                raise RuntimeError("crash protection mismatch")
            if index < 5:
                proc.kill()
                if proc.wait(timeout=5) != -signal.SIGKILL:
                    raise RuntimeError("crash injection failed")
    emit("crash_guard", crashes=5, intake_blocked=True)
    if proc.returncode != 0 or package(app) != identity:
        raise RuntimeError("unclean shutdown or package changed")


def interrupt(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("app", type=Path)
    parser.add_argument("--seconds", type=int, default=5)
    parser.add_argument("--interval", type=int, default=1)
    args = parser.parse_args()
    if platform.system() != "Darwin" or not 1 <= args.interval <= args.seconds:
        parser.error("requires macOS and 1 <= interval <= seconds")
    signal.signal(signal.SIGTERM, interrupt)
    try:
        with tempfile.TemporaryDirectory(prefix="koi-soak-", dir="/tmp") as root:
            run(args, Path(root).resolve())
    except (Exception, KeyboardInterrupt) as error:
        emit("failed", reason=type(error).__name__)
        raise
    emit("complete", scope="service-only")
