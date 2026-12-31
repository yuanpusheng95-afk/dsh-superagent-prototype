# 014 Project packs

A **project pack** is host-owned configuration for one coding project. It carries the repository identity, the Verification Plan and the executable recipes the independent acceptance tester may run. Unlike the original Coding lane assets, a project pack does not live in the target repository, so a ticket PR cannot weaken its own verification plan or replace its own browser smoke script.

The pack is installed under the superagent state directory:

```text
<stateDir>/project-pack/
  pack.json
  scripts/          # optional host-owned recipe scripts
```

`loadProjectPack(stateDir)` reads that file at runtime. If it is absent, the existing DSH Coding lane behavior remains: the old repo-local Verification Plan and DSH Web smoke harness are used for backward compatibility. Once a pack is installed, it is authoritative for independent acceptance.

## Model

`src/app/project-pack.ts` defines the version-1 schema:

- `version`: `1`
- `id` / `name` / optional `description`
- `repository`: `{ provider, slug, baseBranch }` (`provider` is `github`, `codeup`, `gitee` or `gitlab`; `baseBranch` defaults to `main` and is used as `origin/<baseBranch>` when computing the Tester change set)
- `verification`: the existing [Verification Plan schema](012-verification-plans.md)
- `recipes`: a map of recipe id to a host-owned command recipe

Each command recipe has:

- `command`, `args`, optional `cwd` (defaults to `{workspace}`)
- `resultPath` (defaults to `{outDir}/result.json`)
- `resultFormat`: `generic` or `dsh-web-smoke`
- optional `runner` and `timeoutSeconds`

Placeholders available in `args`, `cwd` and `resultPath` are `{workspace}`, `{packDir}`, `{outDir}`, `{head}`, `{base}` and `{changedPaths}`. Relative paths resolve against the host project-pack directory; recipes run as the worker user without a shell.

## Generic result format

A `generic` recipe writes:

```json
{
  "ok": true,
  "head": "<40-char reviewed head>",
  "summary": "Browser smoke passed",
  "screenshots": ["client.png"],
  "runner": "playwright-script",
  "error": "only present on failure"
}
```

The host requires exit code `0`, `ok: true`, and `head` equal to the exact head under acceptance; a stale or missing result fails closed. Screenshots and the result path are retained as Tester evidence. `dsh-web-smoke` keeps the historical DSH result shape (`evidence.head`, `evidence.expectedHead`, tabs, labels, screenshots) for the existing self-host recipe.

## Example

```json
{
  "version": 1,
  "id": "acme-web",
  "name": "Acme Web",
  "repository": { "provider": "github", "slug": "acme/widgets", "baseBranch": "main" },
  "verification": {
    "version": 1,
    "profile": "acme-web",
    "layers": [
      { "id": "browser-smoke", "name": "Browser smoke", "kind": "browser-e2e", "phases": ["ready"],
        "anyChangedPaths": ["client/**"], "recipe": "ui-smoke", "required": true, "status": "active",
        "evidence": ["screenshots"] }
    ]
  },
  "recipes": {
    "ui-smoke": {
      "kind": "command",
      "command": "node",
      "args": ["{packDir}/scripts/ui-smoke.mjs", "--head", "{head}", "--out", "{outDir}/result.json"],
      "resultPath": "{outDir}/result.json",
      "runner": "playwright-script",
      "timeoutSeconds": 240
    }
  }
}
```

An active `browser-e2e` layer must name a recipe that exists in the same pack. A project with no browser layer removes that layer from its plan; the Tester then records `ui.required = false` instead of requiring DSH's smoke files.

## Install and validate

```bash
pnpm project-pack:install -- /path/to/project-pack --state-dir <stateDir>
pnpm project-pack:install -- /path/to/project-pack --state-dir <stateDir> --check
```

The installer validates the pack, copies a pack directory (including host-owned recipe scripts) into `<stateDir>/project-pack/`, and writes the canonical `pack.json`. Passing a single JSON file installs only that file.

## Boundary with Environment Pack and later phases

Environment Pack remains the immutable, operator-approved source of executable host gates; project packs reference the approved gate ids from its Verification Plan. The orchestrator never edits a pack or grants itself new gates.

Phase 1 covers host-owned verification plans and generic browser recipes. Codeup/Gitee/GitLab repository and merge providers and local/remote deployment adapters remain later phases; this document does not claim those are implemented yet.
