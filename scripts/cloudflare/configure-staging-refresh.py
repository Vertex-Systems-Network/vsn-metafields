#!/usr/bin/env python3
"""Validate explicit staging refresh acceptance intent before any mutation."""
import os
import re
from pathlib import Path

def refresh_flags(env):
    requested = env.get("VSN_REQUEST_COORDINATED_REFRESH", "false")
    if requested not in ("true", "false"):
        raise ValueError("Invalid staging refresh acceptance intent.")
    if requested == "false":
        return {"VSN_COORDINATED_OFFLINE_AUTH": "0", "VSN_STAGING_WORKER_REFRESH": "0"}
    if (env.get("GITHUB_EVENT_NAME") != "workflow_dispatch" or
        env.get("GITHUB_REF") != "refs/heads/development" or
        env.get("APP_ENV") != "staging" or
        env.get("VSN_STAGING_REFRESH_ACCEPTANCE_ALLOWED") != "1"):
        raise ValueError("Explicit approved staging refresh acceptance required.")
    secret = env.get("VSN_STAGING_REFRESH_SECRET", "")
    if not re.fullmatch(r"[a-f0-9]{64}", secret) or secret == env.get("SHOPIFY_API_SECRET"):
        raise ValueError("Dedicated staging refresh signing secret required.")
    return {"VSN_COORDINATED_OFFLINE_AUTH": "1", "VSN_STAGING_WORKER_REFRESH": "1"}

if __name__ == "__main__":
    flags = refresh_flags(os.environ)
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8", newline="\n") as handle:
        for name, value in flags.items():
            handle.write(f"{name}={value}\n")
    print("staging_coordinated_refresh_enabled=" + flags["VSN_STAGING_WORKER_REFRESH"])
