"""Regression tests for line-safe Cloudflare staging Neon URL environment."""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

HELPER = Path(__file__).resolve().parents[1] / "scripts/cloudflare/pin-staging-neon-ssl.py"
spec = importlib.util.spec_from_file_location("pin_staging_neon_ssl", HELPER)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

STAGING = (
    "postgresql://qa:unused@"
    "ep-snowy-surf-b3gxl2wf-pooler.c-4.ap-southeast-1.aws.neon.tech"
    "/neondb?sslmode=require&application_name=meta007"
)
DIRECT = (
    "postgresql://qa:unused@"
    "ep-snowy-surf-b3gxl2wf.c-4.ap-southeast-1.aws.neon.tech"
    "/neondb?sslmode=prefer"
)


class TestStagingGitHubEnv(unittest.TestCase):
    def test_two_real_newlines_and_both_neon_urls_are_distinct(self):
        with tempfile.TemporaryDirectory() as directory:
            env_file = Path(directory) / "github-env"
            helper.append_staging_env({
                "GITHUB_ENV": str(env_file),
                "DATABASE_URL": STAGING,
                "DIRECT_URL": DIRECT,
            })
            raw = env_file.read_text(encoding="utf-8")
            self.assertTrue(raw.endswith("\n"))
            self.assertEqual(raw.count("\n"), 2)
            self.assertNotIn("\\nDIRECT_URL=", raw)
            lines = raw.splitlines()
            self.assertEqual(len(lines), 2)
            self.assertTrue(lines[0].startswith("DATABASE_URL="))
            self.assertTrue(lines[1].startswith("DIRECT_URL="))
            self.assertNotIn("DIRECT_URL=", lines[0])
            parsed = dict(line.split("=", 1) for line in lines)
            self.assertIn("-pooler.", urlsplit(parsed["DATABASE_URL"]).hostname)
            self.assertNotIn("-pooler.", urlsplit(parsed["DIRECT_URL"]).hostname)
            for url in parsed.values():
                params = dict(parse_qsl(urlsplit(url).query))
                self.assertEqual(params["sslmode"], "verify-full")
            self.assertEqual(
                dict(parse_qsl(urlsplit(parsed["DATABASE_URL"]).query))[
                    "application_name"
                ], "meta007"
            )

    def test_repeated_pin_never_duplicates_sslmode(self):
        once = helper.pin_staging_ssl(STAGING)
        self.assertEqual(helper.pin_staging_ssl(once), once)
        self.assertEqual(
            [key for key, _ in parse_qsl(urlsplit(once).query)].count("sslmode"),
            1,
        )

    def test_bad_direct_url_fails_before_any_file_write(self):
        with tempfile.TemporaryDirectory() as directory:
            env_file = Path(directory) / "github-env"
            env_file.write_text("PRESERVE=1\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                helper.append_staging_env({
                    "GITHUB_ENV": str(env_file),
                    "DATABASE_URL": STAGING,
                    "DIRECT_URL": "postgresql://local:pass@localhost:5432/dev",
                })
            self.assertEqual(env_file.read_text(encoding="utf-8"), "PRESERVE=1\n")

    def test_newline_injection_and_missing_target_are_rejected(self):
        for value in (
            STAGING + "\nPRODUCTION=1",
            STAGING + "\rFOO=1",
            "",
            "file:///tmp/secret.db",
        ):
            with self.subTest(value=value[:20]):
                with self.assertRaises(ValueError):
                    helper.pin_staging_ssl(value)
        with self.assertRaises(ValueError):
            helper.append_staging_env({
                "DATABASE_URL": STAGING,
                "DIRECT_URL": DIRECT,
            })


    def test_staging_source_dispatch_sha_must_match_checked_out_development(self):
        source_helper = Path(__file__).resolve().parents[1] / (
            "scripts/cloudflare/verify-staging-source-sha.py"
        )
        spec = importlib.util.spec_from_file_location("verify_staging_sha", source_helper)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sha = "a" * 40
        self.assertEqual(module.verify_source_sha(sha, sha, "refs/heads/development"), sha)
        with self.assertRaisesRegex(ValueError, "Development HEAD changed"):
            module.verify_source_sha("b" * 40, sha, "refs/heads/development")
        with self.assertRaisesRegex(ValueError, "development branch"):
            module.verify_source_sha(sha, sha, "refs/heads/main")
        for malformed in ("", "x" * 40, "a" * 39, sha + "\\nEXTRA=1"):
            with self.subTest(malformed=malformed[:10]):
                with self.assertRaisesRegex(ValueError, "Invalid"):
                    module.verify_source_sha(sha, malformed, "refs/heads/development")

    def test_certified_identity_is_loaded_from_configuration(self):
        root = Path(__file__).resolve().parents[1]
        spec = importlib.util.spec_from_file_location("load_staging_identity", root / "scripts/cloudflare/load-staging-identity.py")
        identity = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(identity)
        import tomllib
        stage = tomllib.loads((root / "shopify.app.cloudflare-staging.toml").read_text())
        env = {"SHOPIFY_APP_URL": stage["application_url"], "SHOPIFY_API_KEY": "synthetic-stage",
               "DATABASE_URL": STAGING, "DIRECT_URL": DIRECT}
        values = identity.identity_bindings(root, env)
        self.assertEqual(values["STAGING_APP_URL"], stage["application_url"])
        self.assertNotEqual(values["STAGING_SHOP"], values["PRODUCTION_SHOP"])
        self.assertNotEqual(values["STAGING_NEON_ENDPOINT_ID"], values["PRODUCTION_NEON_ENDPOINT_ID"])
        for changes in ({"SHOPIFY_API_KEY": values["PRODUCTION_SHOPIFY_API_KEY"]},
                        {"SHOPIFY_APP_URL": "https://other.workers.dev"},
                        {"DATABASE_URL": DIRECT}, {"DIRECT_URL": STAGING}):
            with self.assertRaises(ValueError):
                identity.identity_bindings(root, dict(env, **changes))

    def test_coordinated_refresh_requires_explicit_manual_confirmation_and_existing_secret(self):
        root = Path(__file__).resolve().parents[1]
        spec = importlib.util.spec_from_file_location("configure_staging_refresh", root / "scripts/cloudflare/configure-staging-refresh.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        disabled = {"VSN_COORDINATED_OFFLINE_AUTH": "0", "VSN_STAGING_WORKER_REFRESH": "0"}
        self.assertEqual(module.refresh_flags({}), disabled)
        env = {"VSN_REQUEST_COORDINATED_REFRESH": "true", "GITHUB_EVENT_NAME": "workflow_dispatch",
               "GITHUB_REF": "refs/heads/development", "APP_ENV": "staging",
               "VSN_STAGING_DEPLOY_CONFIRMATION": "DEPLOY_DEVELOPMENT_TO_STAGING",
               "SHOPIFY_API_SECRET": "synthetic"}
        self.assertEqual(module.refresh_flags(env), {"VSN_COORDINATED_OFFLINE_AUTH": "1", "VSN_STAGING_WORKER_REFRESH": "1"})
        self.assertEqual(module.refresh_flags(dict(env, VSN_REQUEST_COORDINATED_REFRESH="false")), disabled)
        for changes in ({"GITHUB_EVENT_NAME": "push"}, {"GITHUB_REF": "refs/heads/main"},
                        {"APP_ENV": "production"}, {"VSN_STAGING_DEPLOY_CONFIRMATION": ""},
                        {"VSN_STAGING_DEPLOY_CONFIRMATION": "wrong"}, {"SHOPIFY_API_SECRET": ""},
                        {"SHOPIFY_API_SECRET": " "},
                        {"VSN_REQUEST_COORDINATED_REFRESH": "1"}):
            with self.assertRaises(ValueError):
                module.refresh_flags(dict(env, **changes))

    def test_refresh_acceptance_gates_precede_migration_and_signed_call_follows_health(self):
        workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/cloudflare-staging-deploy.yml").read_text()
        self.assertLess(workflow.index("verify-staging-release-intent.py"), workflow.index("configure-staging-refresh.py"))
        self.assertLess(workflow.index("load-staging-identity.py"), workflow.index("configure-staging-refresh.py"))
        self.assertLess(workflow.index("configure-staging-refresh.py"), workflow.index("Apply staging database migrations"))
        self.assertLess(workflow.index("Verify deployed staging runtime contract"), workflow.index("Verify explicitly enabled staging Worker refresh"))
        self.assertLess(workflow.index("Verify explicitly enabled staging Worker refresh"), workflow.index("Compare staging Worker subscription fingerprint"))
        self.assertIn('default: false', workflow)
        self.assertNotIn('VSN_STAGING_REFRESH_ACCEPTANCE_ALLOWED', workflow)
        self.assertNotIn('VSN_STAGING_REFRESH_SECRET', workflow)
        self.assertIn('VSN_STAGING_DEPLOY_CONFIRMATION:', workflow)
        self.assertIn('VSN_DB_TARGET: neon', workflow)
        self.assertIn('--var "VSN_DB_TARGET:$VSN_DB_TARGET"', workflow)
        self.assertIn('if: github.event_name == \'workflow_dispatch\' && inputs.coordinated_refresh == true', workflow)

    def test_staging_deploy_guard_runs_before_credentials_or_mutations(self):
        workflow = (
            Path(__file__).resolve().parents[1]
            / ".github/workflows/cloudflare-staging-deploy.yml"
        ).read_text(encoding="utf-8")
        guard = "python scripts/cloudflare/verify-staging-source-sha.py"
        self.assertEqual(workflow.count(guard), 1)
        self.assertLess(workflow.index(guard), workflow.index("Pin staging database SSL mode"))
        self.assertLess(workflow.index(guard), workflow.index("Apply staging database migrations"))
        self.assertLess(workflow.index(guard), workflow.index("Deploy isolated Cloudflare staging Worker"))
        self.assertIn("workflow_dispatch:", workflow)
        # Only changing the explicit one-shot staging request marker can
        # trigger an automatic deployment; arbitrary development pushes may not.
        self.assertIn(
            '  push:\n    branches:\n      - development\n    paths:\n'
            '      - "config/ai/staging-deploy-request.json"\n  workflow_dispatch:',
            workflow,
        )
        self.assertEqual(workflow.count("  push:"), 1)
        release_gate = "python scripts/cloudflare/verify-staging-release-intent.py"
        self.assertEqual(workflow.count(release_gate), 1)
        self.assertLess(workflow.index(guard), workflow.index(release_gate))
        self.assertLess(workflow.index(release_gate), workflow.index("Pin staging database SSL mode"))
        self.assertLess(workflow.index(release_gate), workflow.index("Apply staging database migrations"))
        self.assertIn("actions: read", workflow)
        self.assertIn("environment: cloudflare-staging", workflow)
        self.assertIn("GITHUB_TOKEN: ${{ github.token }}", workflow)


    def test_staging_refresh_rollout_readiness_is_read_only_and_fail_closed(self):
        root = Path(__file__).resolve().parents[1]
        spec = importlib.util.spec_from_file_location("verify_staging_refresh_readiness", root / "scripts/cloudflare/verify-staging-refresh-readiness.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        origin = "https://stage.example.workers.dev"
        sha = "a" * 40
        env = {"APP_ENV": "staging", "SHOPIFY_APP_URL": origin, "STAGING_APP_URL": origin,
               "APP_COMMIT_SHA": sha, "VSN_STAGING_WORKER_REFRESH": "1",
               "VSN_COORDINATED_OFFLINE_AUTH": "1"}
        healthy = {"ok": True, "service": "vsn-metafields", "commitSha": sha, "plan": module.EXPECTED_PLAN}
        observed, sleeps = [], []
        replies = iter([healthy, dict(healthy, commitSha="b" * 40), healthy, healthy, healthy])
        def fetch(url):
            observed.append(url)
            return next(replies)
        module.verify_readiness(env, fetch=fetch, sleep=sleeps.append)
        self.assertEqual(observed, [origin + "/healthz"] * 5)
        self.assertEqual(sleeps, [10] * 4)
        for override in ({"APP_ENV": "production"}, {"STAGING_APP_URL": "https://other.workers.dev"},
                         {"VSN_STAGING_WORKER_REFRESH": "0"}, {"APP_COMMIT_SHA": "wrong"}):
            with self.assertRaises(ValueError):
                module.verify_readiness(dict(env, **override), fetch=lambda _: self.fail("Unexpected network call"))
        with self.assertRaisesRegex(ValueError, "three consecutive"):
            module.verify_readiness(env, fetch=lambda _: dict(healthy, ok=False), sleep=lambda _: None)
        workflow = (root / ".github/workflows/cloudflare-staging-deploy.yml").read_text()
        self.assertLess(workflow.index("verify-staging-refresh-readiness.py"),
                        workflow.index("node scripts/cloudflare/refresh-staging-worker-offline-token.mjs"))
        self.assertEqual(workflow.count("node scripts/cloudflare/refresh-staging-worker-offline-token.mjs"), 1)


if __name__ == "__main__":
    unittest.main()
