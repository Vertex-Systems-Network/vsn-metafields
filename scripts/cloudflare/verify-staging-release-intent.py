#!/usr/bin/env python3
"""Fail-closed, CI-gated one-shot deployment from development to isolated staging.

The request marker is intentionally a *push* trigger, not permission to deploy
production. Existing staging identity, migration and Shopify guards still apply.
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.request
from pathlib import Path

EXPECTED_REPOSITORY = "Vertex-Systems-Network/vsn-metafields"
EXPECTED_WORKFLOWS = ("App Validation", "AI Native Quality Gates")
MARKER_PATH = Path("config/ai/staging-deploy-request.json")
MAX_WAIT_SECONDS = 840
POLL_SECONDS = 15


def validate_release_request(marker: dict, *, repository: str, ref: str, sha: str, event: str) -> None:
    if repository != EXPECTED_REPOSITORY or ref != "refs/heads/development":
        raise ValueError("Only the development branch of the VSN repository may deploy staging.")
    if not re.fullmatch(r"[0-9a-f]{40}", sha or ""):
        raise ValueError("Staging source SHA is invalid.")
    if event not in ("push", "workflow_dispatch"):
        raise ValueError("Unsupported staging release event.")
    if (marker.get("environment") != "cloudflare-staging" or
        marker.get("confirmation") != "DEPLOY_DEVELOPMENT_TO_STAGING" or
        marker.get("production_allowed") is not False or
        marker.get("scope") != "META-007-META-011-acceptance"):
        raise ValueError("Explicit staging-only release request marker is invalid.")


def current_ci_results(payload: dict, sha: str) -> dict[str, str]:
    """Only successful development PUSH runs for this exact SHA qualify."""
    runs = payload.get("workflow_runs")
    if not isinstance(runs, list):
        raise ValueError("GitHub Actions results unavailable.")
    selected: dict[str, dict] = {}
    for item in runs:
        if (not isinstance(item, dict) or item.get("name") not in EXPECTED_WORKFLOWS or
            item.get("event") != "push" or item.get("head_sha") != sha):
            continue
        name = item["name"]
        previous = selected.get(name)
        if previous is None or (item.get("run_attempt") or 0, item.get("id") or 0) > (
            previous.get("run_attempt") or 0, previous.get("id") or 0
        ):
            selected[name] = item
    result = {}
    for name in EXPECTED_WORKFLOWS:
        run = selected.get(name)
        result[name] = ("missing" if not run else
                        str(run.get("conclusion") or "pending") if run.get("status") == "completed"
                        else "pending")
    return result


def wait_for_green_ci(*, sha: str, token: str, fetch=None, sleep=time.sleep,
                      monotonic=time.monotonic, max_wait_seconds: int = MAX_WAIT_SECONDS) -> None:
    if not token:
        raise ValueError("GitHub Actions read token is required.")
    if fetch is None:
        def fetch():
            url = ("https://api.github.com/repos/" + EXPECTED_REPOSITORY +
                   "/actions/runs?branch=development&event=push&per_page=100")
            request = urllib.request.Request(url, headers={
                "Authorization": "Bearer " + token,
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "vsn-metafields-protected-staging/1.0",
            })
            with urllib.request.urlopen(request, timeout=15) as response:
                return json.load(response)
    deadline = monotonic() + max_wait_seconds
    while True:
        statuses = current_ci_results(fetch(), sha)
        for name, status in statuses.items():
            if status not in ("pending", "missing", "success"):
                raise RuntimeError(name + " did not pass for the requested SHA (" + status + ").")
        if all(status == "success" for status in statuses.values()):
            print("staging_exact_sha_green_ci=pass")
            print("staging_required_workflows=App_Validation,AI_Native_Quality_Gates")
            return
        if monotonic() >= deadline:
            raise TimeoutError("Exact-SHA development CI did not complete green; no staging deployment.")
        sleep(POLL_SECONDS)


def main() -> None:
    if not MARKER_PATH.is_file():
        raise ValueError("Staging release request marker is missing.")
    marker = json.loads(MARKER_PATH.read_text(encoding="utf-8"))
    sha = os.environ.get("GITHUB_SHA", "")
    validate_release_request(
        marker, repository=os.environ.get("GITHUB_REPOSITORY", ""),
        ref=os.environ.get("GITHUB_REF", ""),
        sha=sha, event=os.environ.get("GITHUB_EVENT_NAME", ""),
    )
    print("staging_release_request=pass")
    wait_for_green_ci(sha=sha, token=os.environ.get("GITHUB_TOKEN", ""))


if __name__ == "__main__":
    main()
