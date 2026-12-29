# dsh-superagent-tester

Independent acceptance-tester component for DSH superagent. After a Worker reports ready and host acceptance passes, the shared
Runtime runs the isolated DSH Web + ego-browser smoke when the Verification Plan selects `web-ui-smoke`, then starts a separate
tester DSH Session under the read-only-files `dsh-superagent-tester` preset. It records a head-bound pass/fail verdict with
real-browser UI evidence (result JSON and screenshots) and gates main review/merge on it.
