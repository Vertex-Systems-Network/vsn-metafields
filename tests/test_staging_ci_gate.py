import importlib.util
import pathlib
import unittest

module_path = pathlib.Path(__file__).resolve().parents[1] / "scripts/cloudflare/verify-staging-release-intent.py"
spec = importlib.util.spec_from_file_location("staging_release_gate", module_path)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

SHA = "a" * 40
MARKER = {
    "environment": "cloudflare-staging",
    "confirmation": "DEPLOY_DEVELOPMENT_TO_STAGING",
    "scope": "META-007-META-011-acceptance",
    "production_allowed": False,
}


def run(name, conclusion, sha=SHA, event="push", status="completed", identifier=1):
    return {
        "name": name, "conclusion": conclusion, "head_sha": sha,
        "event": event, "status": status, "id": identifier,
    }


class StagingReleaseGateTests(unittest.TestCase):
    def test_development_source_and_explicit_marker_required(self):
        gate.validate_release_request(
            MARKER, repository=gate.EXPECTED_REPOSITORY,
            ref="refs/heads/development", sha=SHA, event="push",
        )
        for invalid in (
            dict(MARKER, production_allowed=True),
            dict(MARKER, environment="production"),
            dict(MARKER, confirmation=""),
            dict(MARKER, scope="production"),
        ):
            with self.assertRaisesRegex(ValueError, "release request marker"):
                gate.validate_release_request(
                    invalid, repository=gate.EXPECTED_REPOSITORY,
                    ref="refs/heads/development", sha=SHA, event="push",
                )
        for repo, ref, sha, event in (
            ("Other/repo", "refs/heads/development", SHA, "push"),
            (gate.EXPECTED_REPOSITORY, "refs/heads/main", SHA, "push"),
            (gate.EXPECTED_REPOSITORY, "refs/heads/development", "latest", "push"),
            (gate.EXPECTED_REPOSITORY, "refs/heads/development", SHA, "workflow_run"),
        ):
            with self.assertRaises(ValueError):
                gate.validate_release_request(
                    MARKER, repository=repo, ref=ref, sha=sha, event=event,
                )

    def test_same_sha_green_development_pushes_only(self):
        payload = {"workflow_runs": [
            run("App Validation", "success"),
            run("AI Native Quality Gates", "success"),
            run("App Validation", "failure", sha="b" * 40, identifier=3),
            run("AI Native Quality Gates", "failure", event="pull_request", identifier=4),
        ]}
        self.assertEqual(
            gate.current_ci_results(payload, SHA),
            {"App Validation": "success", "AI Native Quality Gates": "success"},
        )
        gate.wait_for_green_ci(sha=SHA, token="test", fetch=lambda: payload,
                               max_wait_seconds=0)

    def test_missing_or_failed_checks_fail_closed(self):
        self.assertEqual(
            gate.current_ci_results({"workflow_runs": [run("App Validation", "success")]}, SHA),
            {"App Validation": "success", "AI Native Quality Gates": "missing"},
        )
        with self.assertRaises(TimeoutError):
            gate.wait_for_green_ci(
                sha=SHA, token="test",
                fetch=lambda: {"workflow_runs": [run("App Validation", "success")]},
                max_wait_seconds=0,
            )
        with self.assertRaisesRegex(RuntimeError, "did not pass"):
            gate.wait_for_green_ci(
                sha=SHA, token="test",
                fetch=lambda: {"workflow_runs": [
                    run("App Validation", "failure"), run("AI Native Quality Gates", "success")
                ]}, max_wait_seconds=0,
            )
        with self.assertRaises(ValueError):
            gate.current_ci_results({}, SHA)
        with self.assertRaisesRegex(ValueError, "token"):
            gate.wait_for_green_ci(sha=SHA, token="", fetch=lambda: {})

    def test_poll_waits_for_genuine_success(self):
        snapshots = iter([
            {"workflow_runs": [
                run("App Validation", None, status="in_progress"),
                run("AI Native Quality Gates", "success"),
            ]},
            {"workflow_runs": [
                run("App Validation", "success"),
                run("AI Native Quality Gates", "success"),
            ]},
        ])
        slept = []
        gate.wait_for_green_ci(
            sha=SHA, token="test", fetch=lambda: next(snapshots),
            sleep=lambda seconds: slept.append(seconds),
            monotonic=lambda: 0, max_wait_seconds=30,
        )
        self.assertEqual(slept, [gate.POLL_SECONDS])

    def test_latest_failed_rerun_overrides_old_success(self):
        status = gate.current_ci_results({"workflow_runs": [
            run("App Validation", "success", identifier=12),
            run("App Validation", "failure", identifier=13),
            run("AI Native Quality Gates", "success"),
        ]}, SHA)
        self.assertEqual(status["App Validation"], "failure")


if __name__ == "__main__":
    unittest.main()
