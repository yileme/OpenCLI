# CaptionHub: native caption export and offline edit planning

CaptionHub uses its own namespace and private capture sessions; WebCAT routes and sessions are unchanged.

## Verified capture and protocol

The replacement HAR contains **11,205,617 bytes, 203 entries and 196 response bodies**. The exact target-page GET returned HTML with literal JSON assigned to `window.__INITIAL_PACK_DATA__.edit_captions`. Parsing that JSON (without executing JavaScript) establishes a usable read protocol. No separate cue API is invented.

The requested project `ce5348c24b88` / caption set `8c08bcc1b2d8` has **263 captured cues**, language `ZH-HANS`, workflow `in_review`, numeric project ID `407500` and caption-set ID `4758900`. The capture's `noedit` is false and `policies.edit_captions` is true. These are historical snapshot properties, not current authorization.

Cues have native numeric `id`, `caption_set_id`, `in_frame`, `out_frame`, nullable `in_time`/`out_time`, `text`, `document_json`, original-text references, metadata, positioning, styles and speaker fields. Export preserves **all cue fields and array order**. Rich text uses `captionText` documents with text/lineBreak nodes and potentially marks; some captured documents have no type. Do not flatten these to plain text for writeback. Exact timebase is **24,000 ticks/second and 1,001 ticks/frame**; seconds = frame × 1001 / 24000. The displayed 23.976 framerate is rounded. For example, the first captured cue has ID 773881854 and frames 24–153. Native IDs and full timings are in the private export.

`latest_updated_caption_at` is `2026-10-20T23:39:44.643Z` in this capture. It is a caption-set timestamp, **not a verified server compare-and-swap revision**. `snapshotRevision` is a local SHA-256 digest over captured caption-set, cue and policy data, used only to bind an offline plan to its capture.

Captured editor assets establish the following save behavior (not enabled by this CLI):

- `project_show_store-D9C2a4ff.js`: `_updateCaption` merges the original cue with changed values, then PUTs `{caption: completeCue}`. `updateCaptionText` updates both `text` and `document_json`. The query contains `context=TEXT_CHANGE` (and optionally `isUndo`/`isRetry`).
- `user_session_store-Dy-rsoaA.js`: the route helper exported as `sr` resolves `/projects/<project_slug>/caption_sets/<caption_set_slug>/captions/<numeric_cue_id>`.
- `_plugin-vue_export-helper-D9fh5CBS.js`: same-origin browser session authentication and `X-CSRF-Token` from the page's `meta[name="csrf-token"]`; JSON Accept/Content-Type headers.
- The code handles permission errors, save errors and HTTP 423 locks. The inspected save path does not send a revision precondition. No actual caption-save request/response was captured.

The tenant capture has **zero Cookie/Authorization request headers or cookie entries**. A page CSRF token alone is not an authenticated session. No live authenticated reads, writes, submissions or cookie decryption were attempted. Live updates remain disabled because usable authentication and server-enforced conflict protection have not been verified. Mandatory future update support also requires a fresh backup, expected-old/revision checks, diff-only/nonempty changes, locked skips, preservation of timing/markup/workflow and readback verification.

## Commands

From the repository after `npm run build` (use `CI=1` to suppress the global update checker):

```sh
CI=1 node dist/src/main.js captionhub har-import \
  --file /Users/lingsongxiong/Downloads/ted.captionhub.com.har \
  --url https://ted.captionhub.com/projects/ce5348c24b88/caption_sets/8c08bcc1b2d8

CI=1 node dist/src/main.js captionhub status --session SESSION_UUID
CI=1 node dist/src/main.js captionhub captions --session SESSION_UUID
CI=1 node dist/src/main.js captionhub fill --session SESSION_UUID \
  --file /absolute/private/path/edits.json --dry-run
```

`captions` returns the private JSON export path, count, language and revision metadata. Read that file to access exact cue text/markup/timings. It does not print real captions into command logs. `status` reports parsed caption availability; the original `har-import` report remains an unverified capture inventory until parsing. Exports are historical snapshots, never claims of live state.

Fill input is JSON, using the exact export digest, cue ID, original `text` and edited native `document_json`. Synthetic example:

```json
{
  "snapshotRevision": "COPY_FROM_EXPORT",
  "edits": [{
    "id": 3,
    "expectedOld": "Old<br>line",
    "document_json": {
      "type": "captionText",
      "content": [
        {"type": "text", "text": "New"},
        {"type": "lineBreak"},
        {"type": "text", "text": "line"}
      ]
    }
  }]
}
```

The planner accepts edits to existing unmarked text nodes only. It requires the same document skeleton, line breaks and metadata; serializes HTML entities; verifies existing document serialization matches captured `text`; rejects unsupported marks/node types, timing fields, unknown/duplicate IDs, empty replacements and revision/expected-old conflicts. Identical cues are skipped. Caption-set noedit/missing edit policy and explicitly locked/deleted cues are skipped. There is no per-cue lock field in the supplied schema; this is not proof that future server locks are absent.

A successful dry-run writes a private snapshot backup plus a plan containing before/after text and the complete proposed cue objects. It returns paths and counts only. This checks consistency **against the capture**, not against cloud state. Running `fill` without `--dry-run` fails before reading inputs or sending anything. The reserved `live-fill` command always fails closed; no confirm or submit command exists.

The raw evidence tools remain available:

```sh
CI=1 node dist/src/main.js captionhub response-export --session SESSION_UUID --entry 0
CI=1 node dist/src/main.js captionhub probe \
  https://ted.captionhub.com/projects/ce5348c24b88/caption_sets/8c08bcc1b2d8 --offline
```

`response-export` is raw evidence, not a subtitle export. `probe` without `--offline` makes an unauthenticated GET and does not establish caption access.

## Privacy and storage

Imports retain only tenant entries; CDN editor assets were inspected directly in the original private HAR and are not copied into Git or the filtered capture. Never commit real HARs, captions, plans or credentials. Session captures, exports, backups and plans are non-overwriting mode **600** files under `~/.opencli/captionhub/<UUID>/`, with mode **700** directories outside Git repositories. A symlinked store (or a symlink anywhere inside it) is rejected, while platform-symlinked ancestors such as macOS `/var` and `/tmp` are tolerated so temporary stores remain usable; `.git` is refused on the whole path. Saved capture hashes are verified on load. No captured script is evaluated. JSON extraction uses Acorn only to locate the literal expression boundary, followed by JSON.parse.

## Validation

Synthetic tests cover native schema/document binding, literal-only parsing, duplicate/malformed cues, base64 pages, exact field preservation, offline conflicts, locked skips, markup/timing preservation, unsupported rich text, no-write enforcement and private export/backup/plan modes. Existing HAR/probe tests and WebCAT regression tests remain included.

```sh
npm exec -- vitest run --project adapter clis/captionhub clis/webcat/webcat.test.js
npm run build
npm run typecheck
npm run check:typed-error-lint
git diff --check
```

The targeted suite passes 97 tests (73 CaptionHub — 17 URL/probe protocol, 22 caption parsing and plan safety, 18 HAR storage and evidence, 16 live protocol including the 5 live-read failure-classification cases; 24 WebCAT). Build, typecheck and typed-error lint also pass. No production edits were used as tests.

## Live bridge status: unverified

The live bridge implementation has **not** completed an authenticated TED read, save/readback, or restore/readback. Synthetic tests do not verify server acceptance. The public `live-fill` command is disabled before it reads any input or accesses the browser; there is no environment-variable bypass. Internal protocol helpers remain available for controlled development and synthetic tests, not production fill support.

Current channel diagnosis:

- Installed global OpenCLI and the running daemon are v1.8.4; this repository builds v2.0.0. Use the repository CLI for this adapter.
- Doctor reports one connected context, `j5tb33ez`, extension v1.0.20, daemon port 19825. This does not identify which browser/profile owns the user's TED login.
- `opencli browser captionhub-audit tab list` returned `[]`. This is a session-scoped list, **not** an inventory of every browser tab.
- A read-only, explicitly context-targeted `chrome-call tabs.query` request timed out after 10 seconds. Profile-wide tabs and an authenticated TED target could not be established. No target caption request or write was sent.
- Ego Lite's extension installation is unconfirmed. Its logged-in page is not automatically exposed to OpenCLI. The existing private capture session is separate from a browser bridge session.

Concrete next UI action for the parent: **in the browser/profile holding the authenticated TED editor, load the local OpenCLI extension folder `/Users/lingsongxiong/mydev/WebcatCLI/extension` through the extensions page's Developer mode → Load unpacked control.** The folder contains a v1.0.25 manifest and the required `dist/background.js`. If that browser has no Chromium extension support, this action is unavailable there; the editor must be opened and authenticated in a supported Chrome profile. Do not assume the existing connected context is Ego Lite.

After connection, rerun doctor to obtain the actual context, then bind the focused TED editor to a named browser session and list its target ID. The installed v1.8.4 CLI's help confirms positional syntax `opencli browser captionhub-live bind`; check the selected CLI's help when using the repository version. Do not blindly bind whichever browser tab happens to be active.

Once the exact context/tab is established, the repository read-only command is:

```sh
CI=1 ./dist/src/main.js captionhub live-read \
  --session b51623b6-2e5a-41a8-8787-1ba93f4ae344 \
  --browser-session captionhub-live --context CONTEXT_ID --tab TARGET_ID
```

`live-read` reports `cueCount`, `snapshotRevision` and the non-throwing editability view (`editable` plus `blockingReasons` such as `caption_set_noedit`, `edit_captions_false`, `timeline_locked`), so the environment can be judged before any write protocol is trusted. It performs no write and no retry.

Read failures are classified instead of surfacing raw browser strings, and each one names the next step:

| Condition | Error | Meaning |
| --- | --- | --- |
| Bound tab is another URL | `ARGUMENT` | Wrong tab; no request was sent |
| HTTP 401/403 | `AUTH_REQUIRED` | That tab is not signed in to TED CaptionHub |
| Login page or redirect (no editor bootstrap) | `AUTH_REQUIRED` | Read reached a signed-out page; nothing was parsed |
| Other non-2xx | `COMMAND_EXEC` | Editor refused the read; response not parsed |
| Fetch never produced a response | `COMMAND_EXEC` | Offline, blocked, or redirected |

The planning snapshot and the retained bootstrap come from a single parse, so lock and workflow checks cannot disagree with the cues they guard. Unrelated bridge failures (expired session, protocol errors) propagate unchanged rather than being mislabelled as auth problems.

The future controlled write validation still needs a fresh private backup, one demonstrably unlocked cue, save/readback, and restore/readback on project `ce5348c24b88` / set `8c08bcc1b2d8`. Current-value checks include the bootstrap digest (including workflow/policies); readback permits server-derived word-count changes only on the edited cue. GET-before-PUT remains best-effort, not atomic concurrency protection. Keep general live fill disabled until live evidence and concurrency limitations are reviewed.
