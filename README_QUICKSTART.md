# OPH Quickstart

This quickstart assumes PowerShell and a project checked into Git.

## Build the CLI

```powershell
npm install
npm run build
npm link
```

## Initialize a project

```powershell
oph init --project .
```

Edit `openharness.yaml`:

- replace the project name and provider/model IDs;
- describe the reviewed authority hierarchy;
- replace the sample source list with real project-relative source IDs, roles, and paths;
- keep `integrity: locked`, `opencodeIsolation.extensionPolicy: builtins_only`, loopback server settings, and required default verification;
- register support files only when they are known, reviewable inputs.

Do not put secrets, executable commands, permissions, or absolute paths in the project map.

## Compile and audit

Read the complete implementation plan and authority documents with the compiler template. Produce `oph-project.yaml` using exact selectors. Then run a fresh independent audit using the audit template. A compiler or auditor must return `BLOCKED` when phase coverage, authority, helper inputs, or source evidence is incomplete.

## Validate and lock

```powershell
oph project validate --project .
oph project validate --project . --lock
oph phase list --project .
oph phase preview PHASE_001 --project .
```

The lock is intentionally sensitive to changes in the config, manifest, registered sources, and frozen support files. If preview reports `PROJECT_SPEC_STALE`, review and regenerate the map before locking again.

## Check readiness and run

```powershell
oph doctor --project .
oph run --project .
```

Managed unattended runs verify the compatible OpenCode V1 CLI, isolated instructions, an exact built-in tool inventory, disabled extensions/MCP/formatter/LSP, and the effective audit permissions before phase work starts.

## Recover and report

```powershell
oph status --project .
oph pause --project .
oph resume --project .
oph report --project . --view summary
oph report --project . --view human-required
```

Runtime data is kept outside the project worktree. `resume` reconciles an already completed persisted attempt before continuing; it never resets the worktree or rewrites history. `report` is read-only.

## Local quality checks

```powershell
npm run typecheck
npm test
npm run lint
```

These commands are development checks, not a substitute for the configured OPH verification profiles.
