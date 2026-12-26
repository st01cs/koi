"""Check raw service-only soak evidence. Never a GUI or release attestation."""

import argparse
import json
from math import isclose, isfinite
from pathlib import Path

from soak import package


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def report(app, path):
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    require(len(rows) >= 3, "missing samples")
    header, start, *tail = rows
    require(
        header["event"] == "begin"
        and start["event"] == "started"
        and start["mode"] == "ready",
        "invalid start",
    )
    for key, value in package(app).items():
        require(header[key] == value, "package changed")
    require(1 <= header["interval"] <= 60, "sampling interval outside coverage")
    samples = []
    for row in tail:
        if row["event"] != "sample":
            break
        require(
            all(
                isfinite(row[k]) and row[k] >= 0
                for k in (
                    "unix_s",
                    "seconds",
                    "rss_bytes",
                    "cpu_s",
                    "status_ms",
                    "home_bytes",
                )
            ),
            "invalid reading",
        )
        if samples:
            prev = samples[-1]
            for k in ("seconds", "unix_s"):
                require(
                    0 < row[k] - prev[k] <= header["interval"] + 10.001, "sampling gap"
                )
            require(row["cpu_s"] >= prev["cpu_s"], "CPU counter reset")
        samples.append(row)
    require(samples and samples[0]["seconds"] == 0, "missing first sample")
    seconds = samples[-1]["seconds"]
    require(
        abs(samples[-1]["unix_s"] - samples[0]["unix_s"] - seconds) < 2,
        "clock discontinuity",
    )
    result = dict(
        scope="service-only",
        tree_sha256=header["tree_sha256"],
        seconds=seconds,
        samples=len(samples),
        peak_rss_bytes=max(s["rss_bytes"] for s in samples),
        rss_change_bytes=samples[-1]["rss_bytes"] - samples[0]["rss_bytes"],
    )
    events = tail[len(samples) :]
    if not events:
        return dict(result, state="incomplete")
    expected = (
        ["observed", "killed", "started", "killed", "started", "resume_rejected"]
        + ["started"] * 6
        + ["crash_guard", "complete"]
    )
    require(
        [e["event"] for e in events] == expected, "failed or incomplete recovery checks"
    )
    observation = events[0]
    require(
        events[-1]["scope"] == "service-only"
        and events[-2]["crashes"] == 5
        and events[-2]["intake_blocked"] is True,
        "missing crash guard",
    )
    require(
        events[1]["pid"] == start["pid"]
        and events[2]["pid"] == events[3]["pid"]
        and events[2]["mode"] == "paused"
        and events[4]["mode"] == "stopped",
        "restart mismatch",
    )
    for k in ("samples", "peak_rss_bytes", "rss_change_bytes"):
        require(observation[k] == result[k], "observation mismatch")
    elapsed = observation["seconds"]
    require(
        elapsed >= header["seconds"] and isclose(elapsed, seconds, abs_tol=0.001),
        "duration mismatch",
    )
    cpu = 100 * (samples[-1]["cpu_s"] - samples[0]["cpu_s"]) / elapsed
    require(isclose(cpu, observation["single_core_pct"]), "CPU mismatch")
    return dict(
        result,
        state="observed-72h" if elapsed >= 259200 else "short",
        single_core_pct=cpu,
        within_service_budget=cpu <= 0.5 and result["peak_rss_bytes"] <= 120000000,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("samples", type=Path)
    args = parser.parse_args()
    try:
        data = report(args.app, args.samples)
    except (ValueError, TypeError, KeyError, OSError, ArithmeticError) as error:
        parser.error("Invalid evidence: " + type(error).__name__)
    print(json.dumps(data))
    raise SystemExit(
        0 if data["state"] == "observed-72h" and data["within_service_budget"] else 1
    )
