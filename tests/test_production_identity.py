"""Offline production release identity tests; no provider calls or live credentials."""
import importlib.util
import json
import shutil
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("production_identity", ROOT / "scripts/cloudflare/load-production-identity.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ProductionIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in ("shopify.app.toml", "shopify.app.cloudflare-production.toml",
                     "shopify.app.cloudflare-staging.toml", "wrangler.production.jsonc",
                     "config/cloudflare/production-cutover.json", "config/cloudflare/staging-bindings.json"):
            target = self.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        self.contract_path = self.root / "config/cloudflare/production-cutover.json"
        self.contract = json.loads(self.contract_path.read_text())
        db = self.contract["database"]
        self.production = db["production_endpoint_id"]
        self.staging = db["staging_endpoint_id"]
        self.env = {"DATABASE_URL": self.url(self.production + "-pooler"),
                    "DIRECT_URL": self.url(self.production)}

    @staticmethod
    def url(host):
        return "postgresql://synthetic:unused@" + host + ".example.neon.tech/db"

    def test_loads_existing_certified_values_and_optional_direct_url(self):
        result = MODULE.identity_bindings(self.root, self.env)
        self.assertEqual(result["SHOPIFY_API_KEY"], self.contract["shopify"]["client_id"])
        self.assertEqual(result["SHOPIFY_APP_URL"], self.contract["shopify"]["live_url"])
        self.assertEqual(result["WORKER_NAME"], self.contract["production_worker"]["name"])
        self.assertEqual(result["EXPECTED_PRODUCTION_ENDPOINT_ID"], self.production)
        self.assertEqual(result, MODULE.identity_bindings(self.root, {"DATABASE_URL": self.env["DATABASE_URL"]}))
        self.assertEqual(result["PRODUCTION_APP_URL"], result["SHOPIFY_APP_URL"])
        self.assertEqual(result["PRODUCTION_SHOPIFY_API_KEY"], result["SHOPIFY_API_KEY"])
        self.assertEqual(result["PRODUCTION_NEON_ENDPOINT_ID"], result["EXPECTED_PRODUCTION_ENDPOINT_ID"])
        stage = json.loads((self.root / "config/cloudflare/staging-bindings.json").read_text())
        self.assertEqual(result["STAGING_SHOP"], stage["session_resolution"]["expected_shop"])
        self.assertNotIn("VSN_COORDINATED_OFFLINE_AUTH", result)
        self.assertNotIn("VSN_PRODUCTION_WORKER_AUDIT", result)
        self.assertNotIn("VSN_PRODUCTION_WORKER_REFRESH", result)
        self.assertNotIn("DATABASE_URL", result)
        self.assertNotIn("DIRECT_URL", result)

    def test_rejects_wrong_database_and_conflicting_bindings(self):
        for overrides in ({"DATABASE_URL": self.url(self.staging + "-pooler")},
                          {"DATABASE_URL": self.url(self.production)},
                          {"DIRECT_URL": self.url(self.production + "-pooler")},
                          {"DIRECT_URL": self.url(self.staging)},
                          {"DATABASE_URL": ""},
                          {"SHOPIFY_API_KEY": "foreign"},
                          {"PRODUCTION_APP_URL": "https://foreign.workers.dev"},
                          {"PRODUCTION_NEON_ENDPOINT_ID": self.staging},
                          {"STAGING_SHOP": "foreign.myshopify.com"},
                          {"SHOPIFY_APP_URL": "https://foreign.workers.dev"}):
            with self.subTest(overrides=tuple(overrides)), self.assertRaises(ValueError):
                MODULE.identity_bindings(self.root, dict(self.env, **overrides))

    def test_rejects_contract_identity_drift(self):
        for section, key, replacement in (
            ("shopify", "client_id", "foreign"),
            ("shopify", "live_url", "https://foreign.workers.dev"),
            ("production_worker", "name", "foreign"),
            ("database", "production_endpoint_id", self.staging),
        ):
            changed = json.loads(json.dumps(self.contract))
            changed[section][key] = replacement
            self.contract_path.write_text(json.dumps(changed))
            with self.subTest(key=key), self.assertRaises(ValueError):
                MODULE.identity_bindings(self.root, self.env)

    def test_rejects_staging_exclusion_drift(self):
        path = self.root / "config/cloudflare/staging-bindings.json"
        contract = json.loads(path.read_text())
        for replacement in ("foreign", contract["session_resolution"]["forbidden_production_shop"]):
            changed = json.loads(json.dumps(contract))
            changed["session_resolution"]["expected_shop"] = replacement
            path.write_text(json.dumps(changed))
            with self.assertRaisesRegex(ValueError, "staging shop identity"):
                MODULE.identity_bindings(self.root, self.env)
        contract["worker_name"] = "foreign"
        path.write_text(json.dumps(contract))
        with self.assertRaisesRegex(ValueError, "staging Worker identity"):
            MODULE.identity_bindings(self.root, self.env)

    def test_rejects_scope_drift(self):
        path = self.root / "shopify.app.cloudflare-production.toml"
        path.write_text(path.read_text().replace('scopes = "read_products,', 'scopes = "read_customers,read_products,'))
        with self.assertRaisesRegex(ValueError, "scope contract"):
            MODULE.identity_bindings(self.root, self.env)

    def test_both_release_jobs_load_before_production_operations(self):
        workflow = (ROOT / ".github/workflows/production-feature-release.yml").read_text()
        worker, app = workflow.split("  release-shopify-app:", 1)
        loader = "load-production-identity.py"
        self.assertEqual(workflow.count(loader), 3)
        self.assertLess(worker.index("Require green CI"), worker.index(loader))
        self.assertLess(worker.index(loader), worker.index("Resolve production Neon direct URL"))
        self.assertLess(app.index("Require exact released source"), app.index(loader))
        self.assertLess(app.index(loader), app.index("Release production Shopify app config"))
        for binding in ("SHOPIFY_API_KEY", "SHOPIFY_APP_URL", "SCOPES", "WORKER_NAME",
                        "STAGING_NEON_ENDPOINT_ID", "EXPECTED_PRODUCTION_ENDPOINT_ID"):
            self.assertNotRegex(workflow, r"(?m)^      " + binding + r":")


    def test_worker_release_modes_and_guards(self):
        workflow = (ROOT / ".github/workflows/production-feature-release.yml").read_text()
        worker, app = workflow.split("  release-shopify-app:", 1)
        self.assertIn("default: legacy", workflow)
        self.assertIn("actions: read", workflow)
        self.assertLess(worker.index("Require green CI"), worker.index("verify-production-staging-evidence.py"))
        self.assertLess(worker.index("verify-production-staging-evidence.py"), worker.index("Refresh expired production offline"))
        self.assertIn('live_mode != ("worker" if mode == "worker" else "legacy")', worker)
        self.assertIn('"$PREVIOUS_SOURCE_SHA" refresh', worker)
        self.assertIn('"$PREVIOUS_SOURCE_SHA" audit-snapshot', worker)
        self.assertIn('"$EXPECTED_SOURCE_SHA" audit-verify', worker)
        self.assertIn('"$EXPECTED_SOURCE_SHA" audit-verify', app)
        self.assertIn('if: inputs.release_mode == \'bootstrap\'', worker)
        self.assertIn('"$EXPECTED_SOURCE_SHA" refresh', worker)
        self.assertIn('sleep 100', worker)
        self.assertIn('sleep 100', app)
        self.assertIn('failure() && env.WORKER_DEPLOYED', worker)
        self.assertIn('payload.get("commitSha") != os.environ["PREVIOUS_SOURCE_SHA"]', worker)
        self.assertIn('payload.get("productionReleaseMode") != expected_mode', worker)
        self.assertEqual(worker.count('node scripts/cloudflare/audit-production-subscriptions.mjs'), 2)
        self.assertEqual(app.count('node scripts/cloudflare/audit-production-subscriptions.mjs'), 1)
        self.assertNotIn("|| node scripts/cloudflare/audit-production-subscriptions.mjs", workflow)

    def test_production_recovery_inspection_has_separate_confirmation_and_no_release_steps(self):
        workflow = (ROOT / ".github/workflows/production-feature-release.yml").read_text()
        release, inspect = workflow.split("  inspect-recovery:", 1)
        self.assertIn("inputs.release_mode == 'worker')", release)
        self.assertIn("INSPECT_PRODUCTION_RELEASE_RECOVERY' && inputs.release_mode == 'inspect'", inspect)
        self.assertIn("github.ref == 'refs/heads/main'", inspect)
        self.assertIn('test "$(git rev-parse HEAD)" = "$EXPECTED_SOURCE_SHA"', inspect)
        self.assertLess(inspect.index("Require exact green main source"), inspect.index("load-production-identity.py"))
        self.assertLess(inspect.index("npm ci"), inspect.index("secrets.DATABASE_URL"))
        self.assertLess(inspect.index("--inspect-legacy"), inspect.index("--preflight"))
        for forbidden in ("wrangler", "app deploy", "app release", "migrate deploy", "CLOUDFLARE_API_TOKEN", "SHOPIFY_APP_AUTOMATION_TOKEN"):
            self.assertNotIn(forbidden, inspect)
        self.assertEqual(inspect.count("refresh-production-offline-tokens.mjs --preflight"), 1)
        self.assertIn("needs: release-worker", release)
        self.assertNotIn("recover-canary", release.split("  release-worker:", 1)[1].split("    runs-on:", 1)[0])
        self.assertIn("RECOVER_ONE_PRODUCTION_OFFLINE_SESSION' && inputs.release_mode == 'recover-canary'", inspect)
        self.assertLess(inspect.index("Require matching live staging acceptance for canary recovery"), inspect.index("recover-production-offline-canary.mjs"))
        self.assertIn("if: inputs.release_mode == 'inspect'\n        env:", inspect)
        self.assertIn("if: inputs.release_mode == 'recover-canary'\n        env:", inspect)

    def test_worker_recovery_inspection_is_separately_confirmed_and_read_only(self):
        workflow = (ROOT / ".github/workflows/production-feature-release.yml").read_text()
        release, inspect = workflow.split("  inspect-recovery:", 1)
        self.assertIn("          - inspect-worker", release)
        self.assertIn("INSPECT_PRODUCTION_WORKER_RECOVERY' && inputs.release_mode == 'inspect-worker'", inspect)
        self.assertNotIn("inspect-worker", release.split("  release-worker:", 1)[1].split("    runs-on:", 1)[0])
        self.assertLess(inspect.index("Require exact green main source"), inspect.index("Verify live recovery mode"))
        self.assertLess(inspect.index("Verify live recovery mode"), inspect.index("--inspect\n"))
        self.assertIn('mode === "inspect-worker" ? "worker" : "legacy"', inspect)
        self.assertIn('health.productionReleaseMode ?? "legacy"', inspect)
        self.assertIn('redirect: "error"', inspect)
        worker_step = inspect.split("Inspect Worker credential inventory", 1)[1].split("      - name:", 1)[0]
        self.assertIn("if: inputs.release_mode == 'inspect-worker'", worker_step)
        for flag in ("VSN_COORDINATED_OFFLINE_AUTH", "VSN_PRODUCTION_WORKER_AUDIT", "VSN_PRODUCTION_WORKER_REFRESH"):
            self.assertIn(flag + ': "1"', worker_step)
        self.assertIn("run: node scripts/cloudflare/inspect-production-refresh-recovery.mjs --inspect", worker_step)
        self.assertNotIn("--preflight", worker_step)
        self.assertNotIn("recover-production-offline-canary", worker_step)
        self.assertIn("if: inputs.release_mode != 'inspect-worker'\n        env:", inspect)
        self.assertIn("if: inputs.release_mode == 'inspect'\n        env:", inspect)
        self.assertIn("if: inputs.release_mode == 'recover-canary'\n        env:", inspect)

    def test_staging_evidence_requires_manual_success_and_actual_refresh_step(self):
        spec = importlib.util.spec_from_file_location("staging_evidence", ROOT / "scripts/cloudflare/verify-production-staging-evidence.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        run = {"event": "workflow_dispatch", "head_branch": "development", "status": "completed",
               "conclusion": "success", "path": ".github/workflows/cloudflare-staging-deploy.yml",
               "head_sha": "a" * 40, "id": 123, "run_attempt": 1}
        self.assertTrue(module.eligible_run(run))
        for override in ({"event": "push"}, {"head_branch": "main"}, {"conclusion": "failure"},
                         {"head_sha": "invalid"}, {"path": ".github/workflows/app-validation.yml"}):
            self.assertFalse(module.eligible_run(dict(run, **override)))
        steps = [{"name": name, "conclusion": "success"} for name in module.REQUIRED_STEPS]
        job = {"name": "deploy-staging", "conclusion": "success", "steps": steps}
        self.assertTrue(module.accepted_jobs([job]))
        for step in steps:
            step["conclusion"] = "skipped"
            self.assertFalse(module.accepted_jobs([job]))
            step["conclusion"] = "success"

    def test_historical_production_mutations_share_release_serialization_and_guards(self):
        paths = {
            "cloudflare-production-runtime-hotfix.yml": ("Verify current live Worker before hotfix", "Refresh expired production offline Shopify tokens"),
            "cloudflare-production-version-rollback.yml": ("Refuse historical rollback on coordinated or unrelated runtime", "Activate certified rollback version"),
            "cloudflare-production-deploy.yml": ("Require unconsumed pre-cutover policy", "Resolve production Neon direct URL"),
            "production-offline-token-migration.yml": ("Require unconsumed pre-cutover policy", "Migrate and verify production offline tokens"),
            "shopify-production-rollback-railway.yml": ("Require repository-authorized Railway recovery", "Release Railway rollback version"),
        }
        for filename, (guard, operation) in paths.items():
            workflow = (ROOT / ".github/workflows" / filename).read_text()
            self.assertIn("group: production-feature-release", workflow)
            self.assertIn("cancel-in-progress: false", workflow)
            self.assertLess(workflow.index(guard), workflow.index(operation))
            if filename in ("cloudflare-production-runtime-hotfix.yml", "cloudflare-production-version-rollback.yml"):
                self.assertIn('payload.get("productionReleaseMode", "legacy") != "legacy"', workflow)

    def test_historical_policy_denies_consumed_cutover_and_closed_railway(self):
        spec = importlib.util.spec_from_file_location("historical_policy", ROOT / "scripts/cloudflare/require-historical-production-policy.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertFalse(module.allowed(self.contract, "pre-cutover"))
        self.assertFalse(module.allowed(self.contract, "railway-rollback"))
        self.assertFalse(module.allowed(self.contract, "unknown"))
        historical = {"status": "prepared_not_authorized", "shopify": {"live_target": "railway"},
                      "candidate": {"released": False}}
        self.assertTrue(module.allowed(historical, "pre-cutover"))
        self.assertFalse(module.allowed(dict(historical, status="released_post_cutover_verified"), "pre-cutover"))
        self.assertFalse(module.allowed(dict(historical, candidate={"released": True}), "pre-cutover"))

    def test_hotfix_uses_protected_main_identity_before_detached_source(self):
        workflow = (ROOT / ".github/workflows/cloudflare-production-runtime-hotfix.yml").read_text()
        loader = "load-production-identity.py"
        self.assertLess(workflow.index("Require exact prepared runtime hotfix"), workflow.index(loader))
        self.assertLess(workflow.index(loader), workflow.index('git checkout --detach "$EXPECTED_SOURCE_SHA"'))
        self.assertLess(workflow.index("Verify detached hotfix identity"), workflow.index("Resolve production Neon direct URL"))
        self.assertLess(workflow.index("Verify detached hotfix identity"), workflow.index("Refresh expired production offline Shopify tokens"))
        self.assertIn('os.environ["SHOPIFY_APP_URL"] + "/healthz"', workflow)
        self.assertIn('--name "$WORKER_NAME"', workflow)
        self.assertIn("CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}", workflow)
        self.assertIn('window.get("status") != "active"', workflow)
        self.assertIn('update.get("status") != "prepared"', workflow)
        self.assertIn("git merge-base --is-ancestor", workflow)
        for binding in ("SHOPIFY_API_KEY", "SHOPIFY_APP_URL", "SCOPES", "WORKER_NAME",
                        "STAGING_NEON_ENDPOINT_ID", "EXPECTED_PRODUCTION_ENDPOINT_ID"):
            self.assertNotRegex(workflow, r"(?m)^      " + binding + r":")
