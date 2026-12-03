#!/usr/bin/env python3
"""Derive public staging identity from certified config, never from credentials."""
import json
import os
import re
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]

def identity_bindings(root, env):
    with (root / "shopify.app.toml").open("rb") as handle:
        prod = tomllib.load(handle)
    with (root / "shopify.app.cloudflare-staging.toml").open("rb") as handle:
        stage = tomllib.load(handle)
    contract = json.loads((root / "config/cloudflare/staging-bindings.json").read_text())
    cutover = json.loads((root / "config/cloudflare/production-cutover.json").read_text())
    bindings = {
        "STAGING_SHOP": contract["session_resolution"]["expected_shop"],
        "PRODUCTION_SHOP": contract["session_resolution"]["forbidden_production_shop"],
        "STAGING_APP_URL": stage["application_url"],
        "PRODUCTION_SHOPIFY_API_KEY": prod["client_id"],
        "STAGING_NEON_ENDPOINT_ID": cutover["database"]["staging_endpoint_id"],
        "PRODUCTION_NEON_ENDPOINT_ID": cutover["database"]["production_endpoint_id"],
    }
    shop = re.compile(r"[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com")
    endpoint = re.compile(r"ep-[a-z0-9-]+")
    if not all(isinstance(value, str) and value and not any(c in value for c in "\r\n\0") for value in bindings.values()):
        raise ValueError("Invalid staging identity configuration.")
    if not all(shop.fullmatch(bindings[k]) for k in ("STAGING_SHOP", "PRODUCTION_SHOP")) or bindings["STAGING_SHOP"] == bindings["PRODUCTION_SHOP"]:
        raise ValueError("Staging and production shops must be distinct.")
    if not all(endpoint.fullmatch(bindings[k]) for k in ("STAGING_NEON_ENDPOINT_ID", "PRODUCTION_NEON_ENDPOINT_ID")) or bindings["STAGING_NEON_ENDPOINT_ID"] == bindings["PRODUCTION_NEON_ENDPOINT_ID"]:
        raise ValueError("Staging and production Neon identities must be distinct.")
    origin = urlsplit(bindings["STAGING_APP_URL"])
    if origin.scheme != "https" or not (origin.hostname or "").endswith(".workers.dev") or bindings["STAGING_APP_URL"] != f"https://{origin.hostname}" or bindings["STAGING_APP_URL"] == cutover["shopify"]["target_cloudflare_url"]:
        raise ValueError("Invalid certified staging Worker origin.")
    key = env.get("SHOPIFY_API_KEY", "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", bindings["PRODUCTION_SHOPIFY_API_KEY"]) or not re.fullmatch(r"[a-zA-Z0-9_-]+", key) or key == bindings["PRODUCTION_SHOPIFY_API_KEY"] or bindings["PRODUCTION_SHOPIFY_API_KEY"] != cutover["shopify"]["client_id"]:
        raise ValueError("Dedicated staging Shopify app required.")
    if env.get("SHOPIFY_APP_URL") != bindings["STAGING_APP_URL"]:
        raise ValueError("Staging Shopify URL must match the certified TOML.")
    for name, expected in (("DATABASE_URL", bindings["STAGING_NEON_ENDPOINT_ID"] + "-pooler"), ("DIRECT_URL", bindings["STAGING_NEON_ENDPOINT_ID"])):
        url = urlsplit(env.get(name, ""))
        host = url.hostname or ""
        if url.scheme not in ("postgres", "postgresql") or not host.endswith(".neon.tech") or host.split(".")[0] != expected:
            raise ValueError("Staging database must match certified pooled/direct identity.")
    return bindings

if __name__ == "__main__":
    values = identity_bindings(ROOT, os.environ)
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8", newline="\n") as handle:
        for name, value in values.items():
            handle.write(f"{name}={value}\n")
    print("certified_staging_identity=pass")
