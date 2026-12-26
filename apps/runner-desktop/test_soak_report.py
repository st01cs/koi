import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from soak import package
from soak_report import report


class Evidence(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app = Path(temp.name) / "fixture.app"
        self.app.mkdir()
        (self.app / "fixture").write_bytes(b"synthetic")
        self.path = self.app.parent / "fixture.jsonl"
        self.rows = [
            dict(event="begin", interval=60, seconds=259200, **package(self.app)),
            dict(event="started", mode="ready", pid=1),
        ]
        for s in range(0, 259201, 60):
            self.rows.append(
                dict(
                    event="sample",
                    seconds=s,
                    unix_s=s + 10,
                    cpu_s=s / 1000,
                    rss_bytes=1000000,
                    status_ms=10,
                    home_bytes=100,
                )
            )
        self.rows.extend(
            [
                dict(
                    event="observed",
                    seconds=259200,
                    samples=4321,
                    peak_rss_bytes=1000000,
                    rss_change_bytes=0,
                    single_core_pct=0.1,
                ),
                dict(event="killed", pid=1),
                dict(event="started", pid=2, mode="paused"),
                dict(event="killed", pid=2),
                dict(event="started", mode="stopped"),
                dict(event="resume_rejected"),
                *[dict(event="started") for _ in range(6)],
                dict(event="crash_guard", crashes=5, intake_blocked=True),
                dict(event="complete", scope="service-only"),
            ]
        )

    def read(self):
        self.path.write_text("".join(json.dumps(row) + "\n" for row in self.rows))
        return report(self.app, self.path)

    def test_synthetic_series_and_gap(self):
        self.assertEqual(self.read()["state"], "observed-72h")
        del self.rows[100]
        with self.assertRaisesRegex(ValueError, "gap"):
            self.read()

    def test_incomplete(self):
        self.rows = self.rows[:10]
        self.assertEqual(self.read()["state"], "incomplete")

    def test_changed_package(self):
        (self.app / "fixture").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "package changed"):
            self.read()

    def test_mismatched_peak(self):
        self.rows[10]["rss_bytes"] += 1
        with self.assertRaisesRegex(ValueError, "observation mismatch"):
            self.read()
