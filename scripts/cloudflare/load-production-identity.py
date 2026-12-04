#!/usr/bin/env python3
"""Load nonsecret production release identity from existing certified configuration."""
import json
import os
import re
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]


def identity_bindings(root, env):
    def read_toml(name):
        with (root / name).open("rb") as handle:
            return tomllib.load(handle)

    primary = read_toml("shopify.app.toml")
    production = read_toml("shopify.app.cloudflare-production.toml")
    staging = read_toml("shopify.app.cloudflare-staging.toml")
    cutover = json.loads((root / "config/cloudflare/production-cutover.json").read_text())
    worker = json.loads((root / "wrangler.production.jsonc").read_text())
    stage_contract = json.loads((root / "config/cloudflare/staging-bindings.json").read_text())
    values = {
        "SHOPIFY_API_KEY": production["client_id"],
        "SHOPIFY_APP_URL": production["application_url"],
        "SCOPES": production["access_scopes"]["scopes"],
        "STAGING_NEON_ENDPOINT_ID": cutover["database"]["staging_endpoint_id"],
        "EXPECTED_PRODUCTION_ENDPOINT_ID": cutover["database"]["production_endpoint_id"],
        "WORKER_NAME": worker["name"],
        "PRODUCTION_SHOPIFY_API_KEY": production["client_id"],
        "PRODUCTION_APP_URL": production["application_url"],
        "PRODUCTION_NEON_ENDPOINT_ID": cutover["database"]["production_endpoint_id"],
        "STAGING_APP_URL": staging["application_url"],
        "STAGING_SHOP": stage_contract["session_resolution"]["expected_shop"],
    }
    if not all(isinstance(value, str) and value and not any(c in value for c in "\r\n\0")
               for value in values.values()):
        raise ValueError("Invalid production identity configuration.")
    key = values["SHOPIFY_API_KEY"]
    origin = values["SHOPIFY_APP_URL"]
    name = values["WORKER_NAME"]
    shopify = cutover["shopify"]
    certified_worker = cutover["production_worker"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", key) or key != primary["client_id"] or key != shopify["client_id"]:
        raise ValueError("Production Shopify client identity mismatch.")
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not (parsed.hostname or "").endswith(".workers.dev")
            or origin != f"https://{parsed.hostname}" or origin == staging["application_url"]
            or origin != shopify["target_cloudflare_url"] or origin != shopify["live_url"]
            or origin != certified_worker["url"] or shopify["live_target"] != "cloudflare"
            or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name)
            or name != certified_worker["name"] or parsed.hostname.split(".")[0] != name):
        raise ValueError("Production Worker identity mismatch.")
    if (values["SCOPES"] != primary["access_scopes"]["scopes"]
            or not re.fullmatch(r"[a-z_]+(?:,[a-z_]+)*", values["SCOPES"])):
        raise ValueError("Required production scope contract mismatch.")
    stage_origin = urlsplit(values["STAGING_APP_URL"])
    if (stage_origin.scheme != "https" or not (stage_origin.hostname or "").endswith(".workers.dev")
            or values["STAGING_APP_URL"] != f"https://{stage_origin.hostname}"
            or stage_origin.hostname.split(".")[0] != stage_contract["worker_name"]
            or values["STAGING_APP_URL"] == origin):
        raise ValueError("Certified staging Worker identity mismatch.")
    stage_shop = values["STAGING_SHOP"]
    forbidden_shop = stage_contract["session_resolution"]["forbidden_production_shop"]
    shop_pattern = r"[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com"
    if (not re.fullmatch(shop_pattern, stage_shop) or not re.fullmatch(shop_pattern, forbidden_shop)
            or stage_shop == forbidden_shop):
        raise ValueError("Certified staging shop identity mismatch.")
    expected = values["EXPECTED_PRODUCTION_ENDPOINT_ID"]
    stage = values["STAGING_NEON_ENDPOINT_ID"]
    if not all(re.fullmatch(r"ep-[a-z0-9-]+", item) for item in (expected, stage)) or expected == stage:
        raise ValueError("Production and staging Neon endpoints must be distinct.")
    for binding, endpoint in (("DATABASE_URL", expected + "-pooler"), ("DIRECT_URL", expected)):
        url = env.get(binding, "")
        if binding == "DIRECT_URL" and not url:
            continue  # Existing resolver derives and validates it in the Worker release job.
        parsed_db = urlsplit(url)
        host = parsed_db.hostname or ""
        if (parsed_db.scheme not in ("postgres", "postgresql")
                or not host.endswith(".neon.tech") or host.split(".")[0] != endpoint):
            raise ValueError("Production database identity or connection role mismatch.")
    for binding, value in values.items():
        if env.get(binding) not in (None, "", value):
            raise ValueError("Conflicting existing production identity binding.")
    return values


if __name__ == "__main__":
    bindings = identity_bindings(ROOT, os.environ)
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8", newline="\n") as handle:
        for binding, value in bindings.items():
            handle.write(f"{binding}={value}\n")
    print("certified_production_identity=pass")
