# dsh-superagent-tester

Independent pre-merge acceptance-tester component for DSH superagent. After a Worker reports ready and host acceptance passes, the shared
Runtime runs the isolated DSH Web + ego-browser smoke when the Verification Plan selects `web-ui-smoke`, then starts a separate
tester DSH Session under the read-only-files `dsh-superagent-tester` preset. The session audits the request, diff and focused
checks and records a head-bound pass/fail verdict with browser evidence (result JSON and screenshots) that gates main review/merge.
Desktop Computer Use smoke is not part of this pre-merge tester: it is post-merge release acceptance on the deployed `main` app
(see docs/013), and review/merge never requires desktop evidence.
