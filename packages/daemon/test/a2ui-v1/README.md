# A2UI 1.0 fixtures

Upstream [google/A2UI at c2e13e5a6018f0a4305a808212bcfe155e8262e0](https://github.com/google/A2UI/tree/c2e13e5a6018f0a4305a808212bcfe155e8262e0/specification/v1_0). The JSON schemas come from `specification/v1_0/json`. The examples come from `specification/v1_0/test/cases`. The upstream license is included. The original file contents were checked against the Git tree at this revision.

Hive uses a restricted component set. `surface.check.mjs` exercises text variants, client actions, host-rendered evidence, stale revisions and invalid trees. The contact form is a reference fixture only. Its dynamic functions are outside Hive's supported subset.

The Hive extension catalog is in `packages/desktop/hive-catalog.json`. Update the local validators and renderers in `packages/desktop/a2ui.js` together with the host projection in `packages/daemon/src/surface-builder.ts`. Registration alone must never grant authority to send data, run code, approve work or stop a process.
