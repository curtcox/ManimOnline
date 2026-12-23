# Bug reports and feature requests

Part of the [runtime contracts](contracts.md).

## Errors offer a report

An error that may be a defect is shown with **Report this problem** beside it. The button opens
the report form with the error's message, code, service, HTTP status, causes, the start of its
stack and its time filled in, and the recent errors in the log. The reader can add to it, then
chooses how to send it. Nothing is sent before that, and the document is left out unless ticked.

| Export | What it does |
| --- | --- |
| `showFailure(node, error, {doing, instructions})` | Shows `error` in a status element, logs it, and adds the button. `doing` names the action (`'Saving to HashBin'`). With `instructions`, plain `Error`s tell the reader what to do next and get no button. |
| `reportButton(error, {doing, onOpen})` | Only the button, or null when reporting is off or the error is expected. |
| `isReportable(error)` | False for choices and limits: `AbortError`, codes such as `payment_required` or `conflict`, and any error with `expected: true`. `reportable: true` wins over a code. |
| `describeError(error, {doing})` | `{title, text}` as the form receives them. Only the fields above are read. |
| `watchUncaught(document)` | Offers a report for errors nothing caught, in a notice that can be dismissed, once per message. The shell starts it unless feedback is off. |
| `panel.reportError(error, {doing, at})` | On a feedback panel: opens the form filled in, or the problem report below when the app has a topic for this address. Words the reader typed are kept. |

The HashBin, library, named document, connection, QR and AI panels use `showFailure`. In an app,
use it wherever an error's message is put in a status element:

```js
save().catch(error => showFailure(status, error, { doing: 'Saving' }));
```

A save approved on HashBin's own page can fail there. That page then offers **Return to the app
with this error**, and the app shows it with the button.

## "Report a problem", sent to the app's owner

An app whose owner has a [SubEtha](https://subetha.us/docs/problem-reports) topic for reports gets a **Report a
problem** button in its menu, and **Report this problem** beside an error opens the same dialog instead of the form.
Anyone can send one, signed in or not. The dialog shows exactly what would be sent, and nothing leaves the page, not
even a request, before the reader presses **Send report**. The report is encrypted on the reader's device to the
owner's public key.

```json
"feedback": {
  "appVersion": "1.4.0",
  "problemReports": {
    "topic": "@you/app-reports",
    "key": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" },
    "deployments": ["https://app.example/"]
  }
}
```

`subetha reports init @you/app-reports` makes the topic and prints its public key. The page's CSP needs
`connect-src https://subetha.us`; `tools/check.mjs` refuses a topic without it. Optional: `relay` (another instance's
exact origin), `days` (how long the topic keeps reports, default 30; readers are told) and `readers` (who reads them,
default "the people who run NAME").

`deployments` lists the addresses the topic is for. **Served anywhere else, the app has no such button**, so a fork's
reports never reach the first owner. A fork's owner sets their own topic, key and addresses.

A report holds the app's and kit's versions, the page's path (never its query or fragment, which holds the document),
the browser, language and screen size, the last steps, the errors shown to the reader or caught by nothing, and what
the reader writes. The client removes credentials, addresses, telephone numbers and the like. The kit also removes from
an error's message whole lines of the open document, and quoted words and phrases found in it. A single unquoted word
can remain, so an app's messages should quote what they repeat. The console and network logs, screenshots and
document of the bug report form are never in it. When the document cannot be read (`getSnapshot` throws, or returns nothing), the
whole message is left out, since a broken document is what an error is likeliest to quote.

The kit records which dialogs were opened and which actions failed. Record the app's own steps with a fixed name and
small facts, **never the document, a file's name or anything typed**:

```js
recordStep('ran the program', { engine: 'wasm', seconds: 3 });
```

`recordStep` does nothing but keep the last 100 steps in memory, with or without a topic. Errors reach the report through
`showFailure`, `reportButton` and `watchUncaught`, or `panel.noteError(error, {doing})` for one shown another way.
Say in the app's privacy notes what a report holds, who reads it and for how long.

## The report

Bug and feature reporting is **enabled by default** for every Fragment Kit app via
`createShell` and `compactShell` unless explicitly suppressed (`feedback: false` in
`createConfig`, `createShell`, or `compactShell`). `createConfig` validates optional
`feedback` settings (`enabled`, `appVersion`, `supportEmail`, `subethaTopic`,
`webhookUrl`, `webhookHeaders`, `problemReports`, `captureConsole`, `captureErrors`, `captureNetwork`)
and starts a bounded, redacted diagnostics collector in browser pages automatically.
The kit's per-document runtime context auto-wires `HashBinStore`, `HashBinPanel`
(including detached `kind:'report'` redirect callbacks), `createUrlState`, `OfflineClient`,
opt-in `createAi` (`createFeedbackAssistant`), and `createServices` into the default
feedback panel; calling `createFeedbackPanel` explicitly cleanly replaces the default panel
with no duplicate controls.

`format:'fragment-kit-report'`, `version:1` is a single self-contained, bounded
(5 MiB default), CID-verified JSON bundle carrying report kind (`bug` or `feature`),
title, summary, notes, structured details, app/kit version info (`KIT_VERSION` fallback),
sanitized environment/deployment metadata (viewport, screen, device, timing, memory,
storage estimate), optional document snapshot/CID, bounded console/error/network/breadcrumb
logs, validated PNG/JPEG/WebP screenshots, clarifying Q&A, optional app diagnostics, and
auto-redaction metadata. `envelope.parse` rejects report bundles so a report CID or JSON
can never open as document source. `redactSensitive` strips common credentials, Bearer
tokens, PEM blocks, and secret URL parameters; `sanitizeUrl` drops query strings,
fragments, and credentials.

`createDiagnosticsCollector` records console output, uncaught errors, unhandled
rejections, failed `fetch` / resource loads (sanitized origin + path only, never headers
or bodies), and breadcrumbs in a bounded, redacted ring buffer and restores the original
console and `fetch` methods on `destroy()`. `collectEnvironment` and
`collectAsyncEnvironment` gather version and runtime info. `processScreenshotBlob`,
`captureDisplayScreenshot` (`getDisplayMedia`), `captureAppScreenshot` (app hook), and
`openScreenshotAnnotator` (irreversible blackout redaction, pixelation blur, and highlight
boxes on canvas) prepare bounded screenshot attachments.

`serializeReport` computes the exact 256t CID (`computeCID`) shared identically
across all export paths: detached HashBin Publish (`kind:'report'`, two-step
click-armed synchronous publish with redirect handoff), copy/paste Markdown, rich HTML
(`copyReportRich`), and JSON, visible `FKQR1` QR code sequences (with an opt-in
screenshots toggle), unpacked ZIP archive (`buildReportZip` containing `report.md`,
`report.json`, `console.log`, `document.json`, and `screenshots/*`), local
`.fk-report.json` download, pre-filled GitHub Issue links (`githubIssueUrl`, using
`config.repo`), GitHub Gist handoff (`openGitHubGist`), Web Share API (`shareReport`),
`mailto:` handoff, optional Subetha notifications (`quoteSubethaReport` + confirmed
`sendSubethaReport`), optional HTTPS intake webhooks (`submitReportWebhook` with explicit
destination confirmation and no credentials), and direct `?report=<cid>` Report Viewer
links (`reportViewerUrl`, parsed by `urlState.parse` as `{kind:'report', cid}` with
visible failure on invalid CIDs).

`createFeedbackPanel` provides the standard UI and mounts `createReportViewer` to
load and verify reports from 256t CIDs, `?report=<cid>` links, pasted JSON, files, or
scanned QR code sequences, render them strictly as text and validated images, optionally
open the captured document in the app, download JSON/ZIP, or publish a QR-received bundle
to 256t. `node tools/unpack-report.mjs <cid-or-url-or-file> [--out <dir>]` fetches/reads a
bundle, verifies its CID and schema, and extracts `report.md`, `report.json`,
`console.log`, `document.json`, and decoded `screenshots/*`.

AI report assistance works in two modes without violating opt-in AI boundaries: when an
app calls `createAi` (`src/ai/index.js`), `createFeedbackAssistant` auto-wires live models
with explicit destination consent, cost reservation, `maxTokens`, and paste handoff; when
an app does not use `src/ai/index.js`, `createPasteFeedbackAssistant` (in `src/feedback/`,
zero network calls, zero `src/ai/` imports) still provides Copy Prompt / Paste JSON reply
for completeness Q&A, log pruning, and redaction review, applied only on explicit user
action (with undo). Raw screenshot bytes are never sent to AI.
