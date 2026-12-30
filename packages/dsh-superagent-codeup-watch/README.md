# dsh-superagent-codeup-watch

Optional standalone DSH bundle component for the Aliyun Codeup Source. It injects the `orchestrator` service exposed by `dsh-superagent`, registers the `codeup` Source kind, and runs its polling loop on its own plugin lifecycle. It is included in the Superagent bundle and waits paused until its required settings are configured; disable the component in Plugin Manager to hide it.

The Source reads Aliyun Codeup OpenAPI (`https://openapi-aliyuncs.com`, product path `/oapi/v1/codeup/...`) with a personal access token. The token is never stored in Source settings: set the environment variable named by `tokenEnv` (default `CODEUP_ACCESS_TOKEN`) or configure a `tokenFile` path. Settings also name the Codeup organization ID, the repository numeric ID or `group/repo` path, and the agent's Codeup account used for `@mention` detection.

The adapter polls the repository's merge requests and comments, creates Triggers on the Codeup Source, supports the normal Policy admission table for allowed senders and bots, and posts replies as merge request comments with a hidden message marker for idempotent retries. The existing deployment setup still resolves the GitHub repository and account first; Codeup runs alongside those configured Sources.
