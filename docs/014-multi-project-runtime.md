# 014 Multi-project runtime

The current plugin deployment is still one project per DSH process. This document records the target shape and the first implementation slice; it does not claim multi-project execution is already wired.

## Target

One DSH instance should host several project runtimes:

- the DSH process, model connections and Computer Use are shared;
- each project has its own repository, Source configuration, state directory/database, superagent main Session, Policy, prompts, Environment Pack, Verification Plan and Tickets;
- a project switcher scopes the Superagent panel and management views;
- one global Worker slot limit is shared across projects so one project cannot starve the others;
- an in-instance test project can use a fixed seed database and disabled Sources for Desktop Smoke, without launching a second DSH app.

## First slice in `src/projects.ts`

`ProjectDefinitionSchema` records a project id, name, optional GitHub repository, absolute state directory and enabled flag. `ProjectConfigSchema` requires unique project ids and unique state directories. `ProjectRegistry` exposes enabled projects by default and defensive copies for runtime composition. `projectScope()` defines a stable namespace for project-scoped keys, tool arguments and future event metadata.

`resolveProjectConfiguration()` maps the existing single-project `stateDir` to project `default`, or validates a future `projects` list into the same project-aware shape. `ProjectSelection` models the current management-UI project and refuses disabled or unknown project ids. These helpers are still pure: the DSH plugin config and Runtime do not read them yet.

This slice is intentionally side-effect free: it does not yet mount extra runtimes, register extra tools or expose a project switcher. The existing single-project runtime remains the active execution path until project-scoped runtime composition is implemented.

## Next integration steps

1. make deployment configuration accept either the legacy single `stateDir` or a `projects` list, mapping the legacy case to one project;
2. bring up project-scoped Runtime instances with separate stores and main Sessions while sharing one DSH process and a global Worker quota;
3. route Source configuration and tool calls by project id, and add a project switcher to the client;
4. add a fixture/test project using disabled Sources and a seed DB for Computer Use Desktop Smoke and restart checks.
