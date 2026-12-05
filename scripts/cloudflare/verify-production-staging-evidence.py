#!/usr/bin/env python3
"""Require successful manual staging acceptance on the exact release tree."""
import json
import os
import re
import subprocess
import urllib.request

REQUIRED_STEPS = {
    "Verify deployed staging runtime contract",
    "Verify explicitly enabled staging Worker refresh",
    "Verify staging Shopify session and subscription reads",
    "Compare staging Worker subscription fingerprint with certified staging baseline",
    "META-007 isolated Neon and Shopify same-second race acceptance",
}


def eligible_run(run):
    return (run.get("event") == "workflow_dispatch" and run.get("head_branch") == "development"
            and run.get("status") == "completed" and run.get("conclusion") == "success"
            and run.get("path") == ".github/workflows/cloudflare-staging-deploy.yml"
            and isinstance(run.get("head_sha"), str) and re.fullmatch(r"[a-f0-9]{40}", run["head_sha"])
            and type(run.get("id")) is int and type(run.get("run_attempt")) is int)


def accepted_jobs(jobs):
    for job in jobs:
        if job.get("name") != "deploy-staging" or job.get("conclusion") != "success":
            continue
        passed = {step.get("name") for step in job.get("steps", []) if step.get("conclusion") == "success"}
        if REQUIRED_STEPS <= passed:
            return True
    return False


def tree(sha):
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("Invalid release source SHA.")
    result = subprocess.run(["git", "rev-parse", "--verify", sha + "^{tree}"],
                            capture_output=True, text=True, check=False)
    return result.stdout.strip() if result.returncode == 0 else None


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository):
        raise SystemExit("Invalid repository identity.")
    base = "https://api.github.com/repos/" + repository + "/actions/"
    token = os.environ["GH_TOKEN"]

    def get(path):
        request = urllib.request.Request(base + path, headers={
            "Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        })
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)

    expected = tree(os.environ["EXPECTED_SOURCE_SHA"])
    if not expected:
        raise SystemExit("Exact release source tree unavailable.")
    runs = get("workflows/cloudflare-staging-deploy.yml/runs?branch=development&event=workflow_dispatch&status=success&per_page=100")
    for run in runs["workflow_runs"]:
        if not eligible_run(run) or tree(run["head_sha"]) != expected:
            continue
        jobs = get(f"runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")
        if accepted_jobs(jobs["jobs"]):
            print(f"production_matching_staging_acceptance_run={run['id']}")
            return
    raise SystemExit("No matching successful manual staging acceptance with coordinated refresh; refusing Worker release.")


if __name__ == "__main__":
    main()
