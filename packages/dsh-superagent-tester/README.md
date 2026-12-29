# dsh-superagent-tester

Independent acceptance-tester component for DSH superagent. After a Worker reports ready and host acceptance passes, the shared
Runtime runs the isolated DSH Web + ego-browser smoke when the Verification Plan selects `web-ui-smoke`, then starts a separate
tester DSH Session under the read-only-files `dsh-superagent-tester` preset. For desktop-impacting changes selected by
`desktop-smoke`, the same tester Session must invoke Computer Use (`cua_run_code`) on the running packaged DSH Desktop window,
confirm the Superagent panel and restore the original view. It records a head-bound pass/fail verdict with browser and desktop
evidence (result JSON and screenshots) and gates main review/merge on it.
