# Coding Environment interface preview

This folder is a standalone, interactive design preview. It is not the live panel and uses sample data only. It loads the production `src/client/client.css` and the real `dt-env-*` / `dt-acceptance-*` classes so visual feedback can be reviewed without installing anything.

Serve the repository root over loopback (the preview page references `../src/client/client.css`):

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory .
```

Then open:

- `http://127.0.0.1:4173/preview/environment.html`
- `http://127.0.0.1:4173/preview/redesign.html` — second, more deliberate review-room direction
- `http://127.0.0.1:4173/preview/duty-desk.html` — the attention-first Duty Desk design (third direction)

The preview includes:

- the active environment pack, gates and rules;
- cases, candidates with replay states, and proposal forms;
- immutable history and rollback actions;
- the acceptance gate editor under Execution settings;
- host acceptance evidence on a Ticket;
- light/dark themes and a narrow viewport toggle.

Controls for tabs, forms, replay/approve/reject, theme and preview width are simulated locally in `preview.js`; they do not call Superagent.

Screenshots captured from the preview are in `preview/screenshots/`.

The redesign study is a separate static prototype (`redesign.html`, `redesign.css`, `redesign.js`). It explores a top-level Environment workspace rather than a settings subgroup: a quiet rail, a single tab bar, an editorial guardrail ledger, a triage-style review queue with replay receipts, a casebook timeline, immutable releases, and a right-side proposal sheet. Its data is separate sample data and all actions are simulated. It is meant for design review before the production plugin UI is rewritten.

The Duty Desk study (`duty-desk.html`, `duty-desk.css`, `duty-desk.js`) is the third static prototype. It keeps the dsh-superagent domain model and tests a different product surface: a quiet duty briefing, one decision brief for what needs a person, a structured Ticket dossier with host evidence, a compact Work list, Source and Policy status, a Standards & Learning page for governed rule proposals, and an on-demand Supervisor drawer. Dark mode is the default presentation; light and narrow views are included. All data and actions are sample-only.
