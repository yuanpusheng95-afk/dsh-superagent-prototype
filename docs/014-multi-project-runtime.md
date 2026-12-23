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

`resolveProjectConfiguration()` maps the existing single-project `stateDir` to project `default`, or validates a future `projects` list into the same project-aware shape. `ProjectSelection` models the current management-UI project and refuses disabled or unknown project ids.

The DSH plugin config now accepts `projects` entries (`id`, `name`, optional `repository`, `stateDir`, `enabled`) and an optional `activeProject`. `machineOf()` resolves the list, selects `activeProject` (or the first enabled project), and returns a `Machine` carrying `projectId` and `projectName`. During this transition the Runtime still mounts **only the selected project**; the other configured projects are not started until the project supervisor is implemented. A legacy top-level `stateDir` remains the single `default` project.

`ProjectSupervisor` is the lifecycle foundation for mounting enabled projects: a host-supplied factory creates each project runtime, `start()` is idempotent, `stop()` disposes in reverse order, and a failure while creating a later project disposes the already-created runtimes. It is not yet called by the DSH plugin (the factory and project-scoped routing/UI still need to be wired).

`WorkerQuota` is the shared capacity model for the future project runtimes: one FIFO budget across all projects, per-project usage for observability, idempotent releases and abortable waiters that never take a slot. It is not yet connected to the Executor's worker dispatch; wiring it into a global scheduler is a later step.

`src/app/http.ts` now exposes `orchestratorBasePath(projectId?)` and `registerHttp(..., { basePath })`: the legacy/default project stays at `/orchestrator`, while a project Runtime can register its management API at `/orchestrator/projects/<id>/api/...`. The client still calls the default base path; the project switcher will make the base path project-aware when it is wired.

`Runtime` now accepts `{ httpBasePath }` and registers its management API at that path; the default is still `/orchestrator`. The plugin composition currently passes no override, so existing single-project clients are unchanged. A future project-scoped composition can pass `orchestratorBasePath(projectId)` for each isolated Runtime.

The client API module (`src/client/api.ts`) now keeps a module-level API base path with `setProjectApiBasePath(projectId?)` / `projectApiBasePath()` and fetches from that base. Its default is still `/orchestrator`. The project switcher will call the setter after loading the selected project; no switcher is wired yet.

`ProjectSelection.options()` returns the enabled project definitions in display order with a `current` flag, ready for a project-switcher component. It still reads the in-memory registry; listing projects through the host API remains to be wired.

The plugin entry constructs a `ProjectSupervisor` from every enabled project. The selected (legacy or `activeProject`) project keeps the root `/orchestrator` API and gets its scoped `/orchestrator/projects/<id>` alias when it is not `default`; each additional project Runtime is created in an isolated `orchestrator` Cordis scope and registers only its scoped API route. Each Runtime keeps its own state directory, Store, master Session and worker Sessions.

Source plugins now poll every project context: the root Runtime exposes `contexts(kind)` and is given the secondary runtimes via `setSourcePeers`; GitHub and Feishu watchers start one polling loop per returned context. A peer Source kind is registered lazily in that peer's `SourceRegistry`. A client project switcher and shared `WorkerQuota` consumption by the Executor are still follow-up work.

`tests/project-runtimes.spec.ts` is the first two-Runtime integration check: two fixture hosts have distinct stores, master Session ids and command clients, while the root host returns both Source contexts through `contexts(githubKind)`. A second check mounts a Runtime inside `ctx.isolate('orchestrator')` of the same fixture Cordis context: it gets its own store, master Session id and commands, and is returned as the peer Source context. That second Runtime is mounted in setup-pending state because the fixture's fake subprocess answers are bound to the first temp directory; concurrent *configured* Sources and worker turns across projects still need a richer fixture and real DSH validation.

A third check starts two fully configured fixture hosts with one shared `WorkerQuota(1)`: the first project's accepted ticket runs its worker and holds the quota; the second project's accepted ticket stays pending and has no worker Session; the quota remains at 1. Stopping both hosts releases the quota to zero.

`GET /orchestrator/api/projects` (and each project-scoped API base) now returns the project directory with the current project marked, using the project options passed by the plugin composition. The fallback for a Runtime without directory options is its own `Machine`. A front-end switcher consumes this route later; the API exists now.

The panel header now renders `ProjectSwitcher` when more than one project is returned by `GET projects`. Selecting a project stores the id in local storage, switches the client API base path and reloads the panel so every view refetches from the selected project's Runtime. The default project clears the stored selection. The switcher is hidden for single-project deployments.

`tests/client.spec.tsx` renders the overview route with a two-project directory returned by its fetch stub and checks that the switcher shows both project options. Actual selection/reload through a browser and the API-call switch are not yet browser-tested.

The optional plugin config `globalWorkerQuota` creates one `WorkerQuota` shared by every project Runtime in the DSH process. `DshExecutor` passes it to `WorkerSlots`, which reserves a shared slot together with a start, retains it while the worker runs or settles its background work, and releases it when the turn/background work ends; `dispose()` releases any remaining reservations. Each project still applies its own `executor.maxWorkers` as a lower local limit.

`pnpm test:e2e:multiproject` runs `scripts/dsh-multiproject-smoke.mjs`: it starts the original DSH binary in an isolated temporary `DSH_HOME` with two seeded project state directories and `globalWorkerQuota: 2`, then verifies the root and `/orchestrator/projects/fixture` APIs have distinct state directories, ready setup, and correct `current` project directories. The fixture state's ticket title is changed to a distinct marker; the same run uses ego-browser on the DSH Web page: it checks that the switcher lists `Coding` and `Fixture project`, selects `fixture`, waits for the reload, verifies the switcher now reports `fixture` as current and local storage remembers `fixture`, opens the Work tab, opens the fixture-specific ticket row, and finds `主机验收证据` and the approved review marker in its dossier. It passed against the packaged DSH Web server on 2026-12-23; this is an isolated DSH Web API + browser smoke, not yet a Computer Use DSH Desktop-app click test.

## Next integration steps

1. make deployment configuration accept either the legacy single `stateDir` or a `projects` list, mapping the legacy case to one project;
2. bring up project-scoped Runtime instances with separate stores and main Sessions while sharing one DSH process and a global Worker quota;
3. route Source configuration and tool calls by project id, and add a project switcher to the client;
4. add a fixture/test project using disabled Sources and a seed DB for Computer Use Desktop Smoke and restart checks.
