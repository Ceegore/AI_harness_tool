# OpenCode Phase Harness

OpenCode Phase Harness (OPH) is a small TypeScript CLI for executing work from a reviewed, deterministic project map. It keeps large planning documents outside the runtime decision loop: a compiler AI creates `oph-project.yaml`, a human or independent audit reviews it, and OPH validates and locks the inputs before phase materialization.

OPH is English-only, runs on Node.js 22 or newer, and is designed for a project-local workflow. The OpenCode integration is kept behind an adapter boundary so the safety and project logic do not depend on the desktop application.

## Safety contract

- `openharness.yaml` is the human-reviewed source registry and policy boundary. Source IDs, paths, roles, exposure, models, verification, and runtime policy come from it.
- `oph-project.yaml` is untrusted declarative input. It may select sources and selectors, but it cannot define shell commands, Git actions, permissions, secrets, or OpenCode extensions.
- Source selectors are exact whole-file, heading-path, or anchor-range selectors. OPH does not semantically discover phases at runtime.
- A READY map must contain every phase exactly once, in order, with no unresolved issues. Contradictions and missing inputs produce BLOCKED.
- `oph project validate --lock` records hashes for the config, map, registered sources, and support materials. A stale lock blocks phase preview.
- Default verification commands are harness-owned and cannot be disabled by a project map. Medium, high, and critical audit findings are blocking policy by default.
- Managed unattended mode is intended to use loopback, built-in-only OpenCode capabilities and isolated project instructions. Never treat generated project content as permission to weaken these rules.
- OPH never performs destructive Git recovery, silently uploads source bundles, or stores provider credentials.

## Installation

```text
npm install
npm run build
npm link
```

The `oph` executable is then available on the PATH. Use `npm run typecheck`, `npm test`, and `npm run lint` for local checks.

## Project workflow

1. Run `oph init --project .` in the target project. Review the generated `openharness.yaml` and register the source documents in `projectSpec.sources`.
2. Give the complete source set, `SOURCE_INVENTORY.yaml`, and `templates/OPH_PROJECT_COMPILER_PROMPT.md` to a trusted compilation model. It must create only `oph-project.yaml`.
3. Independently review that map with `templates/OPH_PROJECT_COMPILATION_AUDIT_PROMPT.md`. Repair defects from source evidence, or mark the compilation BLOCKED.
4. Run `oph project validate --project .`. If it reports a structurally valid map and the source mapping has been reviewed, run `oph project validate --project . --lock`.
5. Inspect the frozen phase input with `oph phase list --project .` and `oph phase preview PHASE_ID --project .`.

6. Run `oph doctor --project .` before unattended work. It checks the project lock, isolation inputs, runtime location, and compatible OpenCode CLI contract.
7. Run `oph run --project .`. OPH starts a managed loopback OpenCode server, verifies its pinned built-in tool inventory and effective safety policy, executes locked phases, commits checkpoints, runs final verification, and finishes with regression and cross-phase audits.
8. Use `oph status`, `oph pause`, `oph stop`, and `oph resume` with `--project .` to control an external persisted run. Resume reconciles matching completed attempts before it sends a continuation.
9. Use `oph report --project . --view summary` or `--view human-required` for read-only persisted reports.

A full run reports `COMPLETE` only after required final verification and every final-audit gate passes. A configured partial range reports `PARTIAL_COMPLETE` and intentionally skips project-wide final gates.

## Files

- `openharness.yaml`: human-reviewed configuration and trusted source registry.
- `SOURCE_INVENTORY.yaml`: inventory supplied to the external compiler/auditor.
- `oph-project.yaml`: compiled execution map.
- `oph-project.lock.json`: hash lock produced only by OPH.
- `templates/`: versioned compiler and independent-audit contracts.
- `src/`: TypeScript implementation.
- External runtime directory: persisted state, immutable run manifests, recovery metadata, and reports. It is deliberately outside the agent worktree.

## Reporting problems

When OPH blocks, preserve the exact error and inspect the relevant source, selector, configuration, or lock. Resolve the human-review issue, regenerate or audit the map, then create a fresh lock. Do not bypass a stale lock or copy absolute developer paths into project files.
