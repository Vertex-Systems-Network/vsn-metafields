#!/usr/bin/env python3
"""Prevent consumed historical workflows from replacing the live Cloudflare runtime."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def allowed(policy, operation):
    shopify = policy.get("shopify") or {}
    rollback = policy.get("rollback") or {}
    if operation == "pre-cutover":
        return (policy.get("status") in {"prepared_not_authorized", "authorized_not_released"}
                and shopify.get("live_target") == "railway"
                and (policy.get("candidate") or {}).get("released") is False)
    if operation == "railway-rollback":
        return (rollback.get("keep_railway_available") is True
                and rollback.get("strategy") == "railway"
                and (rollback.get("window") or {}).get("status") == "active")
    return False


def main():
    if len(sys.argv) != 2 or not allowed(
            json.loads((ROOT / "config/cloudflare/production-cutover.json").read_text()), sys.argv[1]):
        raise SystemExit("Historical production operation is not authorized by current policy.")
    print("historical_production_policy=pass")


if __name__ == "__main__":
    main()
