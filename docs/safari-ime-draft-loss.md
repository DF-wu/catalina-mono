# Safari IME confirmation and draft synchronization

Confirming macOS Zhuyin text with Enter could empty the Native composer without sending a
message. The defect is a lost editor-to-React synchronization update: Safari deletes and reinserts
the composition before React commits the controlled text prop. The composer previously discarded
the reinsertion because it matched an older prop value.

The fix compares each editor value with the preceding editor value, using the existing `lastText`
ref. It adds no dependency, timer, browser detection, keyboard interception, or storage migration.
The Enter/Shift+Enter bindings and the existing composition handling remain unchanged.

## Native reproduction

Observed on December 7, 2026 with macOS Safari reporting `Version/26.6.2`, the built-in Zhuyin
input source, React 19.3.0, Tiptap 3.31.4, and ProseMirror View 1.42.6. The affected fork baseline
is [`5dc4190`](https://github.com/DF-wu/catalina-mono/commit/5dc4190fbc73178089a324a2b1713f2c1686459a).
The user initially reported the behavior on `catalina.dfder.tw`; the controlled reproduction used
the production Composer component mounted in the local design-system gallery.

1. At the baseline revision, install dependencies with `bun install --frozen-lockfile` and run
   `bun run dev:web`. Use the freshly printed Web URL; ports are allocated dynamically.
2. Open `<Web URL>/design-system#composer` in **macOS Safari**. This gallery mounts the real
   Composer with local demo state. Clear its initial draft.
3. Select the built-in Zhuyin input source and focus the composer. On the standard Zhuyin keyboard,
   press `s`, `u`, `3` to compose `你` (ㄋㄧˇ). Keep the composition active.
4. Press Enter once to confirm the composition. Do not paste `你`: pasting does not reproduce the
   native composition event sequence.
5. On the baseline, the entire draft disappears. Instrumentation of the Composer submit callback
   recorded **no submit call**. On the fixed version, `你` stays in the draft.
6. With the fixed version, press Enter again after composition has finished: the gallery accepts
   the draft and clears it. Separately verify that Shift+Enter adds a line break.

The first-Enter retention and second-Enter submission were verified with native Safari keyboard
input in the gallery. Native Zhuyin confirmation in the full chat was **not** successfully verified;
the full-chat evidence below uses transaction replay and reload. No production deployment was
performed as part of these local checks.

## Check the version served by the deployment

At 00:53 on December 8, 2026 (Taipei), a fresh request to `catalina.dfder.tw` still loaded
`composer-editor--WbcOW_L.js`. Its SHA-256 was
`2586ae579b7722cf9d3343aecf8eb0246572ea14092dd3161fbedaa7f697bf7e`, identical to the file
extracted from `ghcr.io/df-wu/lilac-mono:catalina-5dc4190`. That bundle still compares against
the rendered text prop. The public HTML response had `Cache-Control: no-cache` and
`CF-Cache-Status: DYNAMIC`.

The [image build for the merge of #155](https://github.com/DF-wu/catalina-mono/actions/runs/47847189426)
published `catalina-25ccb4a`. Its editor bundle is `composer-editor-BXVEax9o.js`, SHA-256
`481b526a8811b1ce312be23bb9a21eceafd2a5ac6c32ae0700cf6efd45cba57f`. The bundle contains the
comparison to the preceding editor value. Both `catalina` and `latest` resolved to the merge
revision `25ccb4ae06abb3c24cbfe5a0e2ad523d05892f16` during the check.

By 01:15 (Taipei), both the homepage and the affected chat path served the new entry
`main-tiOeB56p.js`. The entry and editor asset matched the fixed image byte-for-byte. A plain
request and a request with a unique query string both returned the updated homepage. The
user reported that Safari was working again during this interval. This brackets the change in
served assets. It does not identify what triggered the rollout or capture the original
keystroke in the affected chat.

Update the deployment to an image containing #155 using the existing
[installation and update procedures](installation.md). Check that the origin and a fresh Safari
tab serve the editor from the installed revision. In Safari's Web Inspector, the Network tab
shows the loaded `composer-editor-*.js` file. Later builds can have a different file name.
In a disposable chat, type a complete sentence using the macOS Zhuyin input source. While the
whole sentence is still underlined, press Enter once. The text should remain in the composer
and the thread should gain no message. Pressing Enter again should submit the committed text.
Record these results separately from the image check.

## Observed sequence and cause

Temporary native instrumentation observed this normalized sequence on the failing confirmation:

```text
beforeinput / input: deleteCompositionText
  editor onUpdate: text = ""
beforeinput / input: insertFromComposition, data = "你"
  editor onUpdate: text = "你"
compositionend
keydown: key = Enter, keyCode = 229, isComposing = false
  defaultPrevented = false
```

The keydown occurred after the destructive editor/React sequence had already been initiated.
The submit probe stayed silent. This is evidence against the initial hypothesis that confirming
the candidate accidentally sent the message. A `keyCode === 229` guard alone would not repair the
lost synchronization update. The event order above is an observation of this environment, not a
claim that all browsers or all input methods emit the same sequence.

The relevant original code in
[`composer-editor.tsx`](https://github.com/DF-wu/catalina-mono/blob/5dc4190fbc73178089a324a2b1713f2c1686459a/apps/web/src/components/composer-editor.tsx#L606)
updated `lastText.current`, then called `p.onText` only if the serialized document differed from
`p.text` (or skill IDs differed). Here is the failure with unchanged skill IDs:

| Step | Editor text | Rendered `p.text` | Original notification | Consequence |
| --- | --- | --- | --- | --- |
| Before confirmation | `你` | `你` | Already synchronized | Draft contains `你` |
| Safari deletes composition | `""` | `你` | `onText("")` | Parent queues an empty draft |
| Safari reinserts committed text | `你` | Still `你` | Skipped: text equals old prop | Empty draft remains queued |
| React renders the queued state | `你` | `""` | Layout synchronization runs | Editor is replaced with `""` |

The following selected fields from the temporary probe captured the final overwrite:

```json
{"probe":"update","text":"你"}
{"probe":"update","text":""}
{"probe":"update","text":"你"}
{"probe":"replace-from-props","props":"","last":"你","dom":"你"}
```

These are transcribed diagnostic observations. The temporary probes and raw trace files were
removed; they are not permanent telemetry or committed evidence artifacts.

React's state snapshot and batching model explains why `p.text` can remain unchanged between
the two updates. Reading a ref containing the latest **rendered props** does not make a queued
parent update synchronously visible. The editor's own consecutive values are the appropriate
comparison for deciding whether to notify the parent.

## Minimal change and examples

```ts
const previousText = lastText.current;
lastText.current = text;
if (
  text !== previousText ||
  skillIds.join("\n") !== (p.skills ?? []).map((skill) => skill.id).join("\n")
)
  p.onText(text, plain, skillIds);
```

For `你 → "" → 你`, both transitions now notify the parent, even before another render. React
can batch them, and the final state remains `你`. For `你 → "" → 你好`, the final state remains
`你好`. An intentional `你 → ""` deletion still notifies the parent and stays empty. A transaction
that leaves serialized text unchanged still avoids a text-only notification; the independent
skill-ID comparison remains in place.

The ref already participates in external draft synchronization, document switching, and rewind.
Those paths maintain `lastText` while replacing editor content without normal update callbacks.
The patch changes the notification baseline only; it does not add a second draft store or change
the serialized document format. Attachment restoration/removal and plain-text/prefix callbacks
are untouched.

## Automated regression and controls

[`composer-ime.browser.cjs`](../apps/web/tests/composer-ime.browser.cjs) uses an external Playwright
runtime, following the existing `dictation-shortcut.browser.cjs` convention. It does not add a
workspace dependency. Start a fresh `bun run dev:web`, then pass its **empty-thread URL**:

```sh
node apps/web/tests/composer-ime.browser.cjs \
  /absolute/path/to/playwright-core \
  /absolute/path/to/chromium \
  'http://127.0.0.1:PORT/?thread=EMPTY_THREAD_ID' \
  /absolute/path/to/evidence-directory
```

Use the synthetic local fixture only. The script signs in with its built-in fixture account,
not a production account. It loads the real Composer and discovers the React DOM module already
loaded by the Vite fixture. In the gallery, a setup transaction inside its own `flushSync` commits
the initial controlled prop. A separate, single `flushSync` callback then contains both ProseMirror updates:

```js
ReactDOM.flushSync(() => {
  editor.view.dispatch(editor.state.tr.delete(1, editor.state.doc.content.size - 1));
  editor.view.dispatch(editor.state.tr.insertText(replacement, 1));
});
```

The gallery assertion runs after `flushSync` returns, when React has committed the updates made inside
the callback and performed layout synchronization. Flushing each transaction separately would
remove the race being tested; merely waiting a fixed number of frames would not establish a
commit boundary. This flush is test-only, not part of the production fix.

This is a **Chromium transaction-boundary regression**, not OS IME emulation and not a Safari
browser test. The native reproduction above independently establishes the Safari trigger.
For the full-chat integration case, the final text differs from the initial draft. The test waits
for an editable composer before dispatching transactions, so it cannot bypass the draft-loading
guard while the visible editor is disabled. It then waits until the matching IndexedDB draft row
contains the final value, reloads, and checks it again.
This observes the asynchronous persistence boundary instead of assuming React's flush also waits
for Query notifications or IndexedDB writes.

| Case | Expected result |
| --- | --- |
| `你 → "" → 你` before a render | Same text remains |
| `我還有點用嗎` deleted and reinserted in the gallery | Whole phrase remains |
| Intentional final deletion | Draft remains empty |
| `你 → "" → 你好` | Changed final text remains |
| Shift+Enter followed by text | Line break remains |
| Ordinary Enter outside composition | Gallery draft is submitted |
| Changed final text in the actual chat, then IndexedDB commit and reload | Final draft remains, not the initial setup text |

The longer-text case replaces the entire plain document. It does **not** establish preservation
of rich nodes surrounding a partial composition range. Japanese/Korean IMEs, iOS Safari, other
Safari releases, and native IME behavior in other browsers were not verified.

On the baseline editor source, the first gallery assertion failed with an empty editor. To
verify the whole-phrase assertion independently, we replayed only `我還有點用嗎` on a fresh
fixture and confirmed that each page loaded the intended comparison. With the old comparison
the gallery lost the phrase. With the fix it kept the phrase. The full chat kept it in both
runs, so the gallery is where this replay catches the regression. The full-chat case checks
that a changed value persists through IndexedDB and reload. Native first-Enter behavior is
checked separately using the Safari steps above. The script saves `composer-ime.png` and
`chat-ime.png` in the supplied evidence directory.

## Validation and review boundaries

- Workspace typechecking passed.
- Focused composer/editor/codec tests: 236 passed, one failed. The failure is the existing
  `leaves Ctrl+Alt+digit to the thread shortcuts` assertion in `composer-tiptap.test.ts`. Running
  that case with the original baseline editor also failed.
- The local full `bun run check` attempt had 53 of 59 gates pass. Remaining failures involved
  unavailable Cargo/Go/Redis, the custom-media macOS `/var` versus `/private/var` path assertion,
  and the web shortcut assertion above. Only the web shortcut failure was independently checked
  against the baseline; the others must not be described as proven baseline failures.
- Full CI and reviewer results for the final commit belong in the linked PR. Local environment
  failures do not establish that CI passes, and the browser script is a separate manual check.

## Fork CI prerequisite: symmetric upgrade snapshots

The first final-head CI run and its targeted retry both failed the existing
`conversations written by the previous release render the same` assertion in
[`upgrade.e2e.ts`](../apps/core/tests/e2e/upgrade.e2e.ts): post-upgrade activity data contained
`output: "written before upgrade"`, while the pre-upgrade expected value omitted that field.
See [the original job](https://github.com/DF-wu/catalina-mono/actions/runs/47828562000/job/146661246456)
and [the retry](https://github.com/DF-wu/catalina-mono/actions/runs/47828562000/job/146669976717).

The test loaded deferred activity text with `withActivityText` only **after** the upgrade. Its
before snapshot used only `settled`, which does not fetch omitted activity text. The separate
test-only correction hydrates the before snapshot with the same existing helper. That helper
fetches text only for parts marked `omitted`; older releases carrying inline output keep their
existing behavior. The full equality assertion remains, so missing or changed tool output still
fails. This harness does not mount the browser composer, and the correction changes no production
code or stored data. CI on the corrected head must confirm the test passes.

This is independent of the Safari defect and is kept in a separate commit for the fork's required
CI gate. Exclude this prerequisite and the fork maintenance documents from an upstream composer
patch unless upstream separately needs and reviews the test correction.

## References and upstream transfer

1. [React: State as a Snapshot](https://react.dev/learn/state-as-a-snapshot) explains why each
   render's props and handlers retain that render's state values.
2. [React: Queueing a Series of State Updates](https://react.dev/learn/queueing-a-series-of-state-updates)
   explains batching and processing multiple queued updates. The observed trace, rather than this
   general documentation alone, establishes the timing in this composer.
3. [W3C Input Events, September 28, 2016 working draft](https://www.w3.org/TR/2016/WD-input-events-20160928/)
   defines the historical `deleteCompositionText` and `insertFromComposition` names observed in
   Safari. This is a historical draft, not a claim that the current Input Events specification
   mandates this event sequence.
4. [UI Events: composition event order](https://www.w3.org/TR/uievents/#events-compositionevent-event-order)
   provides the composition lifecycle context. Native event ordering must still be verified in
   the browser under test.
5. [React DOM: flushSync](https://react.dev/reference/react-dom/flushSync) documents the explicit
   synchronous commit boundary used only by the browser regression harness.
6. [Pinned upstream editor source](https://github.com/stanley2058/lilac-mono/blob/a046919dafbeefa537162929620cf04982bfdf56/apps/web/src/components/composer-editor.tsx)
   contains the same `text !== p.text` notification comparison. This source inspection supports
   proposing the minimal patch upstream; it is **not** a completed reproduction on an upstream
   checkout.

For an upstream PR, carry the editor fix and relevant regression/reproduction material, adapt
the test to upstream's fixture conventions, and repeat native Safari reproduction plus baseline
red/fixed green checks against the selected upstream base. Fork changelog/index/footprint updates
are maintenance for this repository. The current PR targets `DF-wu/catalina-mono` only.
