#!/usr/bin/env python3
"""Bounded read-only staging rollout readiness before the signed mutation."""
import json
import os
import re
import time
import urllib.request
from urllib.parse import urlsplit

EXPECTED_PLAN = {"id": "pro-plan", "amount": 60, "currencyCode": "USD",
                 "interval": "EVERY_30_DAYS", "trialDays": 5}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_health(url):
    request = urllib.request.Request(url, headers={
        "Cache-Control": "no-cache, no-store",
        "Pragma": "no-cache",
        "User-Agent": "vsn-staging-refresh-readiness/1.0",
    })
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=10) as response:
        if response.status != 200:
            raise ValueError("Unexpected staging health response.")
        return json.loads(response.read(16385))


def verify_readiness(env, fetch=read_health, sleep=time.sleep):
    origin = env.get("SHOPIFY_APP_URL", "")
    parsed = urlsplit(origin)
    sha = env.get("APP_COMMIT_SHA", "")
    if (env.get("APP_ENV") != "staging" or env.get("VSN_STAGING_WORKER_REFRESH") != "1"
            or env.get("VSN_COORDINATED_OFFLINE_AUTH") != "1"
            or env.get("STAGING_APP_URL") != origin
            or parsed.scheme != "https" or not (parsed.hostname or "").endswith(".workers.dev")
            or origin != f"https://{parsed.hostname}" or not re.fullmatch(r"[a-f0-9]{40}", sha)):
        raise ValueError("Certified explicitly enabled staging readiness required.")
    consecutive = 0
    # Six bounded read-only attempts, spaced ten seconds apart. Three
    # consecutive exact responses are a rollout readiness heuristic, not
    # a guarantee that all edge locations have converged.
    for attempt in range(6):
        try:
            payload = fetch(origin + "/healthz")
            ready = (isinstance(payload, dict) and payload.get("ok") is True
                     and payload.get("service") == "vsn-metafields"
                     and payload.get("commitSha") == sha
                     and payload.get("plan") == EXPECTED_PLAN)
        except (OSError, ValueError, TypeError):
            ready = False
        consecutive = consecutive + 1 if ready else 0
        if consecutive == 3:
            return
        if attempt < 5:
            sleep(10)
    raise ValueError("Staging rollout did not provide three consecutive matching health responses.")


if __name__ == "__main__":
    try:
        verify_readiness(os.environ)
        print("staging_refresh_rollout_readiness=pass")
    except (ValueError, OSError):
        raise SystemExit("Staging refresh readiness failed; signed mutation was not attempted.")
