# GitHub Copilot Repository Instructions

Read `AGENTS.md` and `.ai/manifest.json` first. Infer the active role from the user's request and repository state, then load the manifest's common + role-specific files instead of blindly loading every protocol document.

GitHub repository reality is authoritative. Never bypass atomic Worker claim ownership, current Supervisor fencing token, explicit consent gates, required CI/security checks, or repository governance. Use `AUTO-AGENT.md` for Worker mode and `SUPERVISOR.md` + `ORCHESTRATOR.md` for Supervisor mode.

## Branch and release flow (mandatory for every AI agent)

Follow `docs/development-release-flow.md` and `config/development-flow.json`: **local/dev → staging → production**.

1. Start every change from the latest `development` branch (`git fetch origin development` then branch from `origin/development`), never from `main`.
2. Open the pull request with base `development`. Never open a feature PR into `main` and never push to `main` directly.
3. Staging is deployed only by the manual **Cloudflare Staging Deploy** workflow (or the `config/ai/staging-deploy-request.json` marker on `development`), and only when the user explicitly asks for it. Record staging evidence before going further.
4. Production goes through a reviewed `development → main` release PR, then the manual **Production Feature Release** workflow on an exact protected-`main` SHA, and only on the user's explicit authorization.
