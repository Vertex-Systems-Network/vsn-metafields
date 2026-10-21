# Gemini Adapter

Read `AGENTS.md` and `.ai/manifest.json` before acting. Select the active role and load only the manifest's common + role files.

Treat repository/Git/tests as source of truth. Respect technology/scope consent, atomic Worker claims, Supervisor fencing, quality/security gates, and GitHub governance. Worker mode follows `AUTO-AGENT.md`; Supervisor mode follows `SUPERVISOR.md` + `ORCHESTRATOR.md`.

## Branch and release flow (mandatory for every AI agent)

Follow `docs/development-release-flow.md` and `config/development-flow.json`: **local/dev → staging → production**.

1. Start every change from the latest `development` branch (`git fetch origin development` then branch from `origin/development`), never from `main`.
2. Open the pull request with base `development`. Never open a feature PR into `main` and never push to `main` directly.
3. Staging is deployed only by the manual **Cloudflare Staging Deploy** workflow (or the `config/ai/staging-deploy-request.json` marker on `development`), and only when the user explicitly asks for it. Record staging evidence before going further.
4. Production goes through a reviewed `development → main` release PR, then the manual **Production Feature Release** workflow on an exact protected-`main` SHA, and only on the user's explicit authorization.
