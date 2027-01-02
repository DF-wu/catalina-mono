# Fork Differences

[English (canonical)](./fork-differences.md) · [繁體中文](./fork-differences.zh-TW.md)

2026-12-16 snapshot of [Catalina Mono](https://github.com/DF-wu/catalina-mono) and
[Lilac Mono](https://github.com/stanley2058/lilac-mono). Catalina main
[`bf5014d6`](https://github.com/DF-wu/catalina-mono/commit/bf5014d6253e3f5626bcd3975b64036128dbbea0)
contains Lilac main
[`c59da0ee`](https://github.com/stanley2058/lilac-mono/commit/c59da0ee362b4896f37f2b65333917327237fda0)
through [Catalina #163](https://github.com/DF-wu/catalina-mono/pull/163). The two-tip diff covers
501 paths, including tests, generated files, and historical documentation. The tables group changes
by behavior. [Compare the pinned trees](https://github.com/stanley2058/lilac-mono/compare/c59da0ee362b4896f37f2b65333917327237fda0...DF-wu:catalina-mono:bf5014d6253e3f5626bcd3975b64036128dbbea0).

After this snapshot, [Catalina #168](https://github.com/DF-wu/catalina-mono/pull/168) incorporates
Lilac `5ab58c15` and its [entry-point hardening and Clerk device sessions](../MIGRATIONS.md#tool-server-login-and-review-hardening).
Schema 8 keeps Discord mirror reservations alongside web sessions. Discord reads remain posted-only,
relay control stays disabled, and Telegram recall rechecks chat access. The upstream Rust analyzer
checks wrapped Result handlers and distinguishes reassigned values without relaxing the CI gates.

[Catalina #171](https://github.com/DF-wu/catalina-mono/pull/171) integrates Lilac `331e3f1f`.
Core requires the upstream [Rust workflow parser](../DEVELOPMENT.md#workflow-parser). Catalina tests
that it loads as the configured container user. The upstream Rust analyzer replaces the TypeScript
syntax plugin. Catalina uses the upstream [repeated-condition rule](../scripts/architecture/native/src/syntax/branches.rs)
unchanged rather than porting the safeguards from [#119](https://github.com/DF-wu/catalina-mono/pull/119).
It can flag a repeated condition as redundant even when an initialized `var` writes to the binding,
a getter returns a different value, a destructured binding shadows a constant, or implicit coercion changes the result.

[Catalina #174](https://github.com/DF-wu/catalina-mono/pull/174) integrates Lilac `a2bf4331`
([Lilac #42](https://github.com/stanley2058/lilac-mono/pull/42)), which upstreams the paged
Native transcript link repair from [#170](https://github.com/DF-wu/catalina-mono/pull/170) and
[#172](https://github.com/DF-wu/catalina-mono/pull/172). Shared runtime, store, surface-store,
and manifest code matched upstream at that point.

## Upstream sync 176

[Catalina #176](https://github.com/DF-wu/catalina-mono/pull/176) uses the fixed Lilac tip
[`0f1f084e`](https://github.com/stanley2058/lilac-mono/commit/0f1f084efb0476f4aa864b575e783a41a03fc797).
The opening snapshot was `112bfdff`. The forward sync adds 44 commits after `5cd03cfb`.
The integration keeps the Catalina release baseline,
[installer notices](../LICENSE) from [#177](https://github.com/DF-wu/catalina-mono/pull/177),
image identities and [review snapshot rules](./upstream-sync.md#open-review-snapshots) from
[#179](https://github.com/DF-wu/catalina-mono/pull/179).

- Heartbeats can list configured SSH hosts and run a fixed diagnostic script. The probe may upload
  and start `lilac-remote`. The heartbeat allowlist excludes `ssh.exec` and `ssh.upload`.
  Agents use Bash for file discovery after removal of `glob` and `fuzzy_search`.
- Local and SSH commands and files use one Lilac runner session per host. The shell fallback is
  gone. Catalina keeps bounded byte reads in the Rust runner. The image smoke test runs commands
  as the configured account. A missing runner can trigger one retry at launch with the current
  token. Command exit 127 does not repeat the command. [Upgrade notes](../MIGRATIONS.md#commands-and-files-through-one-runner-session)
- Redis shutdown follows Lilac. Concurrent stop and close still destroy the ephemeral group once.
- Context search can use a topic alone. Discord thread reads can show the posted opener when its
  parent channel is allowed. Message-target transcript reads remain disabled. Heartbeat runs and
  their subagents can list the configured Native owner's threads and runs without a surface identity.
- The Rust matcher follows Lilac's leading-dot rules. `[!.]*` can match `.env`, including inside
  a brace group. Catalina keeps regression cases in the [runner tests](../apps/remote-runner/src/files/glob_match.rs).
- Lilac handles provider media, compaction of older history, oversized requests and HTTP 413
  recovery. A retry can omit attachments from the model input while leaving stored history intact.
- Native uses Lilac's [queue recovery](https://github.com/stanley2058/lilac-mono/commit/6792d7454be03b1def901a545826da8bd03a6614)
  and reconciles transcript links at startup and on delivery. Catalina retains receipt and blob
  failure tests, Send Now ordering, Return to draft, reply usage, rollback metadata and Discord
  recording. Web keeps [touch prompt navigation](./native-surface.md#conversation-behavior)
  alongside Lilac's reading position and history paging changes.
- Identical compatibility schemas share one stored file. Expansion preserves every previous-release
  Catalina schema byte for byte. [Upgrade notes](../MIGRATIONS.md#upstream-sync-176)

## Upstream sync 189

[Catalina #189](https://github.com/DF-wu/catalina-mono/pull/189) combines Catalina
`3a72dd38` with [Lilac `27f4706a`](https://github.com/stanley2058/lilac-mono/commit/27f4706a0bd534d379ae7f3bd91fd29a34ece97b).
The earlier snapshots above describe their own releases.

- Core uses upstream pipeline startup and recovery, schedule authority, workflow actions,
  persistent local login, file snapshots and [live model curation](./core-config.md#model-capability-overrides).
  Trusted conversations share the heartbeat. Review access and [cutover risks](../MIGRATIONS.md#upstream-sync-189).
- [Send Now](./native-surface.md#send-now) converts one queued follow-up into an active-run steer.
  The composer and the other entries keep their contents and order. Ordinary steering and
  scheduled turns follow Lilac admission.
- T3 service watches can wake the same session beyond ten completions. Stop holds wakes
  until user input. An opt-in [workflow watch](../examples/plugins/t3-completion/README.md#watch-a-durable-workflow)
  keeps the request open and needs Workflows enabled in Labs.

## Automatic subagent steers

Core follows Lilac for automatic and forced steers. An accepted message that a child misses
gets a follow-up keyed by the accepted delivery. It bypasses the ordinary capacity limit.
If it cannot start, Core records a failed run. The former UUIDv7 convention, separate
registration receipts and cancellation checks are retired.
[Migration](../MIGRATIONS.md#automatic-subagent-steer-recovery) · [Dispatcher](../packages/workflow/src/workflow-subagent-dispatcher.ts)

## Roadmap summary

- **Upstream PRs** · 8 merged (plus [#42](https://github.com/stanley2058/lilac-mono/pull/42) after the snapshot), 4 closed unmerged, and 0 open from this fork. [Verified PR history](#upstream-contributions)
- **Previously identified upstream candidates** · Origin-session authority and OpenAI `web.search`. Both remain unsubmitted review topics in this snapshot.
- **Open maintenance review** · Issue #141 tracks active worker probes versus passive watchdog snapshots, including isolate identity, missed rounds, snapshot freshness, and health endpoint latency. It also tracks where to put Discord mirror logic while preserving commit, reservation, and restart behavior. Policy questions include Telegram outbox behavior after access is revoked, Discord cross-surface reads, and provider finish reasons and media rejection. Other review topics include named-provider credential diagnostics and moving fork regressions out of recurring sync conflict paths. [Issue #141](https://github.com/DF-wu/catalina-mono/issues/141)

## Current product differences

The Send Now entry includes [Catalina #165](https://github.com/DF-wu/catalina-mono/pull/165), which follows the pinned snapshot.

| Area | What Catalina adds | Maintenance decision and evidence |
| --- | --- | --- |
| Telegram | Optional bot for DMs, groups, and forum topics. Supports streamed HTML replies, media, cancellation and reactions, command aliases, workflow cards and reply waits, and allowlisted cross-surface recall. | Keep ingress, workflow target revalidation, and memory filtering aligned. Long polling only. The local index covers messages the bot saw or sent, with one thread per chat or topic and attachment metadata. See [operator guide](./telegram-surface.md) and [Discord parity gaps](./telegram-feature-parity.md). |
| Native touch navigation | The conversation header opens a list of prompts, including individual turns in a DM. | Keep the desktop rail and its grouped DM previews. [Conversation controls](./native-surface.md#conversation-behavior) · [Catalina #185](https://github.com/DF-wu/catalina-mono/pull/185) |
| Native queued drafts and send controls | **Return to draft** withdraws your own eligible queued follow-up and restores text, command intent, and inline or separate files. Catalina adds a visible **Send options** chevron next to the send button for desktop and touch. Choose **Steer** or **Queue follow-up** for the current draft, then press send. The menu also offers **Interrupt run** when available. Lilac's single send button derives its action from run state and uses Ctrl/Cmd to queue a regular follow-up. **Send Now** steers the active run with one eligible queued follow-up and preserves the remaining queue and draft. | Withdrawal requires writable browser storage and an empty regular draft. A durable Core receipt and browser storage support cross-tab retry. Catalina also restores editor selection on a matching remount. [Conversation controls](./native-surface.md#conversation-behavior) · [Send Now](./native-surface.md#send-now) · [Catalina #157](https://github.com/DF-wu/catalina-mono/pull/157) · [#161](https://github.com/DF-wu/catalina-mono/pull/161) · [#165](https://github.com/DF-wu/catalina-mono/pull/165) |
| Native reply usage | An account-scoped Web preference shows reported input/output and prompt cache tokens, elapsed time, and first-text timing per reply. Recovery and fallback can yield partial figures. | Update Core and clients together for the optional terminal and replay fields. Existing replies keep their original data. [Reply token usage](./native-surface.md#reply-token-usage) · [Catalina #148](https://github.com/DF-wu/catalina-mono/pull/148) |
| Native read aloud | Web plays a selected message through an OpenAI-compatible speech endpoint. Long messages start with a sentence or line when possible and prefetch one segment ahead. PCM streams with response-specific sample rates and adaptive buffering. | Separate from the Core voice microphone. Opt in on the device, allow the Native browser origin, and keep the optional key in tab memory. [Read aloud](./native-surface.md#read-aloud) · [Catalina #159](https://github.com/DF-wu/catalina-mono/pull/159) · [#160](https://github.com/DF-wu/catalina-mono/pull/160) |
| [T3 Code completion](../examples/plugins/t3-completion/README.md) | Docker enables this Level 1 plugin by default. With `t3code` MCP, a service job waits for a thread and its delegates. An opt-in await job watches one durable workflow without idle wakes. | Trusted primary native and Discord requests only. Reattach by receipt after a lost watch. |
| Core speech and custom media plugins | Optional external Level 2 examples. `speech.transcribe` can use Core voice transcription settings and `speech.synthesize` uses its own plugin settings. Custom media demonstrates OpenAI-compatible image and new-api-compatible video operations. | Install explicitly for trusted Core requests. [Core speech](./core-speech.md) · [Custom media](../examples/plugins/custom-media/README.md) |
| Image generation | Upstream's `generate.image` script runner gains `providers.openaiCompatible` when `OPENAI_COMPATIBLE_BASE_URL` is set. The recipe covers listing models, generation, URL or base64 results, and multipart edits. | Keep the provider and recipe aligned with the shared runner. Provider errors stay with the selected endpoint and scripts require trusted access. [OpenAI-compatible image provider](./generate-image-openai-compatible.md) |
| OpenAI web search | Core config v2/v3 accept `openai` in `tools.web.extract.providers`. `web.search` uses Responses `web_search` and returns citations followed by uncited retrieved sources. `tools.web.openai` selects the model and context size, including named compatible endpoints. | Each OpenAI attempt has a 30-second deadline. Date filters guide the model. `web.extract` skips this search-only provider. [Setup and fallback](./web-search-openai.md) |
| Native Discord recording | An opt-in webhook records committed human messages and visible assistant text or ready attachments. Threaded mode routes Native conversations to separate Discord child threads. | Best effort from activation forward. Check routing, edits, and rollback reconciliation together. [Recording setup and guarantees](./native-discord-mirror.md) |
| Identity and image delivery | Catalina Web/PWA branding and repository links. The variant workflow verifies and publishes Catalina and Claudia GHCR images with variant and SHA tags, and owns Core `latest` as Catalina. Images include `rsync`. The installer prepares the selected runtime account's data. | Both variants use UID/GID 3000 and separate account/home names. Publication verifies the candidate SHA and checks main freshness before pushing tags. CI smokes all three account variants. Tag releases invoke reusable CI. [Rename compatibility](./catalina-mono.md) · [Installer and images](./installation.md#release-and-image-overrides) · [Build workflow](../.github/workflows/build-image.yml) |
| Upstream integration | Scheduled every six hours. Clean candidates run CI before advancing unchanged main and triggering image publication. Git conflicts open a review PR with read-only Claude analysis and request `Catalina-df` review. | Failed gates hold publication. Humans resolve conflicts. CI enforces the strict footprint and runs the fork plugin suites. [Sync guide](./upstream-sync.md) · [CI](../.github/workflows/ci.yml) · [Code review](../DEVELOPMENT.md#code-review) · [Review config](../.coderabbit.yaml) |

## Retained fixes and integration behavior

Native Web keeps Settle, Unsettle and draft discard behind a titled action sheet on no-hover
devices. Preserve touch reordering and position-aware Undo on both touch and desktop when syncing
the [conversation sidebar](./native-surface.md#conversation-behavior).

The paged transcript repair from [Catalina #174](https://github.com/DF-wu/catalina-mono/pull/174)
is historical. [Native runtime](../packages/surface-native/src/runtime.ts) now links deferred sends
on startup and reconciles individual requests on delivery and output changes.
[Recovery and costs](./native-surface.md#persistence-and-rollback)

| Area | Effect at the pinned tips | Evidence or next check |
| --- | --- | --- |
| Native checkpoint rollback | Removes discarded out-of-order text from SQLite and client replay, compacts part indexes, preserves reactions and replacement edits on surviving messages, and reconciles tracked Discord copies, including newly visible text within the mirror budget. Clips mirrored text at Unicode code-point boundaries. | Keep recovery and mirror regressions when updating shared coalescing or replay. [Recovery](./native-surface.md#persistence-and-rollback) · [Downgrade](../MIGRATIONS.md#native-output-recovery-frontier) · [Catalina #163](https://github.com/DF-wu/catalina-mono/pull/163) |
| Native cache | [Projection 5](../MIGRATIONS.md#cached-threads-in-the-browser) isolates replay writes from older Catalina tabs. Drafts, separate attachments and withdrawal receipts keep their keys. | [Cache](../apps/web/src/cache.ts) · [Tests](../apps/web/tests/cache.test.ts) |
| Native Web auth loading | When Root subscribes to the client, Catalina also loads auth information if the client is already online. Account controls can populate even if the online event occurred before the subscription. Later online events still trigger loading. | Recheck the already-online mount and reconnect paths together. [Web entry point](../apps/web/src/main.tsx) · [Auth loader](../apps/web/src/auth-info.ts) |
| Surface relay after reanchor | If the output stream switches lanes during commentary, Catalina remembers that the next final answer may start with a phase separator. The reducer tracks and removes that separator from the new lane's finalized answer. | Test commentary, reanchor, and finalization together when syncing relay changes. [Bus relay](../apps/core/src/surface/bridge/subscribe-from-bus.ts) · [Relay reducer](../apps/core/src/surface/bridge/relay-output-reducer.ts) |
| Media input | Catalina recognizes binary HEIF filenames for Native summaries and converts HEIF for Discord summaries. | [HEIF guide](./native-surface.md#heif-attachments) |
| OpenAI prompt caching | An `openai/` Responses alias can request a 12-hour minimum over SSE. Omitting the lifetime preserves the provider default. | Keep the [decision adapter](../packages/utils/openai-decision-model.ts) aligned with the installed `ai` when updating the OpenAI SDK. [Configuration and write costs](./core-config.md#openai-prompt-cache-lifetime) |
| Agent and compatible providers | Catalina executes parsed local tool calls on nonstandard finish reasons such as `other` and tracks provider-reported usage. | [Adapter](../packages/agent/adapters/ai-sdk/adapter.ts) |
| Origin-session authority and context reads | Scoped tools use the initiator's session. `context` reads Native and Discord refs and handles lists and search. Telegram recall keeps conversation thread IDs and offsets. Thread sends and interrupts use the run's own surface. A Native run with a linked Discord account can read, list and search there. Discord reads return posted channel messages and reject message-target transcript reads. Catalina omits Lilac's relay-derived Native read path for Discord agents. | Recheck the caller and the allowed surface for each operation when syncing. [Tool authority](../apps/core/src/tool-server/request-control-authority.ts) · [Discord reads](../packages/surface-discord/src/discord-thread-control.ts) · [Orchestrate](../apps/core/src/tools/orchestrate.ts) |
| Delivery and retry | Native Send Now uses the shared delivery lifecycle. An unpublished steer returns to its original position after its target ends. Later turns wait while a Send Now delivery remains unresolved. For current subagent behavior, see [automatic steers](#automatic-subagent-steers). | [Send Now](./native-surface.md#send-now) · [Delivery](../packages/request-delivery/src/coordinator.ts) |
| GitHub publication and replacement | Issue and review prompts explain automatic final publication and request `NO_REPLY` after explicit publication or successful `gh pr review`. Replacement keeps pending interrupts retryable after the new prompt is committed. | Publication guidance depends on the model. Keep redelivery coverage for unfinished interrupts. [Webhook](../packages/surface-github/src/webhook/github-webhook-server.ts) · [Durable delivery tests](../packages/surface-github/tests/github-webhook-durable-delivery.test.ts) |
| Native HTML previews | The shared single-file preview has Catalina-specific local capture checks and producing-session temp paths. The visualize helper decodes escaped local paths and rejects `<base href>`. | Compare file access and asset inlining when syncing preview changes. [Preview capture](../packages/surface-native/src/resources-live.ts) · [Visualize skill](../packages/utils/builtin-skills/visualize/SKILL.md) |
| SSH and filesystem | Catalina retains bounded file reads. Lilac owns SSH execution and remote working directories. | [SSH execution](../packages/execution/src/ssh/ssh-exec.ts) · [Runner byte reads](../apps/remote-runner/src/files/read.rs) |
| Build and compatibility tooling | [Upgrade tests](../DEVELOPMENT.md#end-to-end-agent-scenarios) rebuild the selected Catalina predecessor's native dependencies even on cache hits. Remote macOS cross-builds reuse stable Zig linker paths in Cargo's cache. The previous-release protocol schema exporter stages files before replacing its baseline. | Recheck cache reuse and failed exports when updating release tooling. [Runner build](../scripts/build-remote-runner.ts) · [Schema exporter](../apps/core/scripts/generate-client-protocol-compat.ts) |
| Core diagnostics and fault handling | Worker heap probes add per-isolate counters to memory incidents. Periodic samples include RSS and peaks. Catalina uses shared pipeline startup and preserves deferred Bash-output Panics through cleanup. | Keep upstream watchdog restart policy, and check worker responses and failure preservation on runtime updates. [Memory diagnostics](./docker-deployment.md#core-memory-diagnostics) · [Startup](../apps/core/src/runtime/main.ts) · [Output sanitizer](../packages/execution/src/bash-output-sanitizer.ts) |

## Upstream Contributions

GitHub's paginated upstream pull list with `state=all` returned 34 PRs across all authors and head
repositories. Twelve match the fork's contribution history, all filed by `DF-wu` from
`DF-wu/catalina-mono` (formerly `DF-wu/lilac-mono`). Dates below are UTC GitHub merge or close
dates. Every linked merge SHA is an ancestor of both pinned mains. [Upstream pull requests](https://github.com/stanley2058/lilac-mono/pulls?q=is%3Apr).

### Accepted Upstream Contributions

| Upstream PR | Merged (UTC) | Accepted scope | Status at the pinned tips |
| --- | --- | --- | --- |
| [#1](https://github.com/stanley2058/lilac-mono/pull/1) | 2026-02-19 · [`bd78042d`](https://github.com/stanley2058/lilac-mono/commit/bd78042d4de8856c369a849f0b3b2b198e14f909) | Pluggable web-search provider layer with Exa, config selection, result normalization/tests, `EXA_API_KEY` and optional `EXA_API_BASE_URL`. | Shared Exa support. Catalina's Responses search is separate. |
| [#4](https://github.com/stanley2058/lilac-mono/pull/4) | 2026-02-20 · [`957a9248`](https://github.com/stanley2058/lilac-mono/commit/957a9248e03151d32e5a1f3962481577ef131e3d) | Wire `TAVILY_API_BASE_URL` into the Tavily provider. | Shared. |
| [#5](https://github.com/stanley2058/lilac-mono/pull/5) | 2026-02-21 · [`43212721`](https://github.com/stanley2058/lilac-mono/commit/43212721fc83046937009697b547f8e12def0225) | Add the Tavily setting to sample env and docs, and trim and normalize custom Tavily and Exa base URLs. | Shared. |
| [#13](https://github.com/stanley2058/lilac-mono/pull/13) | 2026-06-08 · [`5688a065`](https://github.com/stanley2058/lilac-mono/commit/5688a065acc4046899dbc9c9499bf12388eb2618) | Mark agent-authored GitHub comments and tighten issue-comment trigger parsing to stop self-trigger loops. | Shared. Final-publication prompt guidance is a separate Catalina patch. |
| [#35](https://github.com/stanley2058/lilac-mono/pull/35) | 2026-10-05 · [`9e5da1a5`](https://github.com/stanley2058/lilac-mono/commit/9e5da1a5568ff5d0ef7fc2b574cd6de5b367fd92) | Use the configured GitHub host for `In reply to` links to issue/PR bodies or comment anchors in replies and workflow progress. | Shared, including GHES host handling. Originated in Catalina [#49](https://github.com/DF-wu/catalina-mono/pull/49) and [#78](https://github.com/DF-wu/catalina-mono/pull/78). [Permalink contract](./github-reply-permalinks.md) |
| [#36](https://github.com/stanley2058/lilac-mono/pull/36) | 2026-11-11 · [`7b2f0abc`](https://github.com/stanley2058/lilac-mono/commit/7b2f0abcbe7e03d7ef311415b7e634875abca8d6) | Derive stable namespaced UUIDv8 webhook delivery identities and normalize legacy workflow cancellation keys on the wire while preserving stored keys for completion. Includes durable-bus tests. | Shared UUID logic. The later replacement interrupt retry is a separate Catalina patch. [Compatibility](../MIGRATIONS.md#uuid-request-delivery-identities) |
| [#39](https://github.com/stanley2058/lilac-mono/pull/39) | 2026-12-08 · [`5dd1d368`](https://github.com/stanley2058/lilac-mono/commit/5dd1d368caba7d08dfeafa8270e0093747a0062a) | Compare consecutive editor values when Safari confirms IME text with Enter so the delete/reinsert sequence preserves the draft. | Same fix at both tips. Catalina retains the transaction regression harness and integration evidence from [#155](https://github.com/DF-wu/catalina-mono/pull/155) and [#156](https://github.com/DF-wu/catalina-mono/pull/156). Selection restoration is separate. [Safari diagnosis](./safari-ime-draft-loss.md) |
| [#40](https://github.com/stanley2058/lilac-mono/pull/40) | 2026-12-15 · [`4f231c6f`](https://github.com/stanley2058/lilac-mono/commit/4f231c6fe550696693b13bafe7a5cc7f093f431e) | Share the unbounded stored-message decoder between turn and standalone records, with a 130-part startup regression. Wire replay remains bounded to 128 parts per message page. | Same decoder at both tips. Catalina [#162](https://github.com/DF-wu/catalina-mono/pull/162) shipped the fix before [#163](https://github.com/DF-wu/catalina-mono/pull/163) adopted upstream's version. Rollback projection and Discord reconciliation remain separate Catalina changes. |
| [#42](https://github.com/stanley2058/lilac-mono/pull/42) | 2026-12-23 · [`a2bf4331`](https://github.com/stanley2058/lilac-mono/commit/a2bf433196bdc955b01b3a8a453c5b5a20e76f1e) | Paged, yielding Native transcript link repair, streaming single-turn decode, ownership validation, indexed lookups for healthy sends/replies, and cross-page checkpoint protection. | Post-snapshot. Same production code at both tips via Catalina [#170](https://github.com/DF-wu/catalina-mono/pull/170), [#172](https://github.com/DF-wu/catalina-mono/pull/172), and [#174](https://github.com/DF-wu/catalina-mono/pull/174). Catalina retains extra store-visit, send-group mismatch, deterministic shutdown, and behind-cursor late-reply regressions. |

### Closed Without Merge

| Upstream PR | Closed (UTC) | Outcome |
| --- | --- | --- |
| [#6](https://github.com/stanley2058/lilac-mono/pull/6) | 2026-03-30 | README rewrite opened by mistake. |
| [#14](https://github.com/stanley2058/lilac-mono/pull/14) | 2026-06-15 | Accidental draft for Discord plain-preview stats. The maintainer explained that stats would be re-ingested as assistant text. The patch was retired in Catalina. |
| [#15](https://github.com/stanley2058/lilac-mono/pull/15) | 2026-07-12 | Structured custom image providers. Superseded by the independent upstream [script runner](https://github.com/stanley2058/lilac-mono/commit/05115838). Catalina's gateway extension targets that runner. |
| [#22](https://github.com/stanley2058/lilac-mono/pull/22) | 2026-07-30 | GitHub reply comment links with a fixed host. Reworked into the host-aware [#35](https://github.com/stanley2058/lilac-mono/pull/35). |

## Shared behavior and retired variants

- **Inherited.** The Core, Discord, GitHub, workflow and plugin foundations come from Lilac. December
  syncs include Core voice input (transcript, recording, or both), the compact send button, code-block
  language selection, message-level search jumps, HEIF previews, reply-chain images, hourly catalog
  refresh, installed themes, and bounded streamed text chunks. TUI and reference previews join adjacent text chunks verbatim. Native search is upstream, with extra
  Catalina coverage for isolation, ordinals, and pagination. The Rust SSH runner, structured Core/MCP
  settings, named compatible servers, heartbeat and telemetry defaults are also inherited.
  [Catalina #145](https://github.com/DF-wu/catalina-mono/pull/145) · [#161](https://github.com/DF-wu/catalina-mono/pull/161) · [#163](https://github.com/DF-wu/catalina-mono/pull/163) · [Voice modes](./native-surface.md#core-voice-input)
- **Independent convergence.** Catalina's long-paste patch [#146](https://github.com/DF-wu/catalina-mono/pull/146)
  converged on the upstream [paste implementation](https://github.com/stanley2058/lilac-mono/commit/9c2d5a57).
  Both now attach ordinary text pastes at 32 KiB or when the inline draft would exceed its limit.
  The earlier Catalina threshold preference is retired. Catalina-specific attachment handling here is for returned drafts. Both tips also hydrate deferred
  activity text on both sides of the upgrade snapshot comparison. The latter came from an independent
  [upstream test fix](https://github.com/stanley2058/lilac-mono/commit/20dda780), outside Safari PR #39.
- **Superseded or retired.** The upstream Core microphone replaces Catalina browser dictation,
  including the old ASR endpoint, language and key settings, and shortcuts. Browser read aloud stays
  available. The script runner replaces the old structured image-provider configuration. Historical
  Architecture Atlas, smart-search, Discord working-indicator defaults and plain-preview stats
  patches, and the empty-reply flag have no live fork feature claim.
  [Catalina #164](https://github.com/DF-wu/catalina-mono/pull/164) · [Voice migration](../MIGRATIONS.md#voice-input) · [Image migration](../MIGRATIONS.md#image-generation-script-interface)

## Fork Code Layout

Group changes under fork-owned modules where practical. Paths under Core are relative to `apps/core/src` unless shown from the repository root. The [upstream footprint allowlist](../scripts/fork/upstream-footprint.txt) records why each changed upstream-owned path is needed, including test-only changes.

| Feature | Fork-owned modules | Integration in shared paths |
| --- | --- | --- |
| Telegram surface | `surface/telegram/` owns the adapter, polling, outbox, rendering and store. `packages/surface-contracts/src/telegram` owns the protocol. The router is split across `telegram-request-router.ts`, `telegram-request-router-composition.ts` and `telegram-request-router-publish.ts`. `telegram-surface-runtime.ts` resolves the adapter, supervises ingress and handles config reload and workflow target authorization. | `runtime/create-core-runtime.ts` and `compose-builtin-surface-runtimes.ts` register and order startup. The shared types, built-in protocols, request IDs and adapter in `packages/surface-contracts` carry platform and attachment contracts. The router shares Discord gate and directive helpers and uses `formatSurfaceMetadataLine`. The relay and transcript store carry platform-aware refs. The workflow engine, waits, operation policy, progress projector and view, trigger scheduler and durable store handle Telegram targets and revalidation. |
| Telegram conversation memory | `packages/conversation-memory/src/telegram-conversation-source.ts` projects SQL views, message records and attachment metadata from `telegram-surface.db`. `telegram-surface-runtime.ts` supplies the source and hydrates attachments. | `packages/conversation-memory/src/thread-store.ts` owns the source union and allowlist filters. `thread-service.ts`, the search and summarization workers and their protocols, and `thread-worker.ts` carry the projection. Core wires in the source and bot name. `bus-agent-runner.ts` labels recalled Telegram content, `conversation-thread.ts` exposes the filter and `TOOLS.md` describes Telegram links. |
| Telegram configuration and command aliases | `packages/utils/core-config/telegram-surface.ts` defines types, defaults and schema. `telegram-runtime.ts` resolves the token and database path. `packages/utils/custom-commands-menu.ts` parses aliases and `packages/utils/menu-aliases.ts` assigns them. | `core-config/types.ts`, `v1.ts`, `v2.ts` and `core-config.ts` carry the surface field, version handling and exports. `packages/utils/custom-command-manager.ts` owns the alias index, and `packages/utils/index.ts` exports the shared helpers. |
| Native touch navigation | `apps/web/src/components/PromptJump.tsx` renders the touch sheet and `prompt-page.ts` bounds each page. | `TimelineRail.tsx` shares the outline and previews. `Timeline.tsx` routes both controls through the same turn selection. |
| Native queued drafts and cache | `apps/web/src/components/chat-draft.tsx` restores text and files and retains command intent. | `Chat.tsx`, `QueuedMessage.tsx`, `Composer.tsx` and its editor and Markdown codec own the UI and attachment conversion. `draft-store.ts` tracks in-flight work. `cache.ts` owns IndexedDB eviction recency and the withdrawal record across tabs. `packages/client-protocol/src/rpc.ts` declares `runs.withdrawQueued`. `packages/surface-native` dispatches RPCs to `packages/native-store/src/store.ts`, which owns the atomic withdrawal and retry receipt. The same store claims the Send Now entry. `packages/surface-native/src/execution.ts` delivers it through the existing steer path. [Native queue RPCs](./native-surface.md#send-now-rpc) |
| Native reply usage | `packages/agent/reported-model-usage.ts` normalizes reported counters. `bus-agent-runner/native-turn-usage.ts` aggregates them. `apps/web/src/components/TokenUsage.tsx` renders the reply figures. | AI SDK, OpenAI Responses and Claude SDK adapters feed usage through `agent-adapter.ts` and the agent executor. `bus-agent-runner.ts` emits it on the Native terminal event. `packages/event-bus/native-output.ts`, Native `output.ts` and `output-projection.ts`, and `packages/client-protocol/src/replay.ts` carry it to the client. Web preferences and `TimelineTurn.tsx` control display. |
| Native read aloud and speech plugins | `apps/web/src/speech.ts`, `speech-text.ts` and `speech-pcm*.ts` own speech requests, segmentation and playback. `ReadAloud.tsx` and `SpeechSettings.tsx` render controls. `examples/plugins/speech` and `examples/plugins/custom-media` own their callables and provider setup. | Chat owns playback lifetime and preferences store account-level options. The existing Level 2 plugin loader registers the speech tools. The plugin uses `resource.materialize` and `attachment.add_files`. |
| Native rollback and Discord recording | `packages/surface-native/src/discord-mirror*.ts` owns the commit observer, webhook delivery, child-thread routing, attachment selection and recovery reconciliation. | Native `runtime.ts` installs the mirror. `packages/native-store` tracks edit provenance and `packages/surface-native` compacts surviving parts on rollback. `store.ts` commits projection and replay and owns mirror reservations. `adapter.ts` and `store-surface.ts` carry edit and reaction changes into the projection. `store-review.test.ts` and the projection and mirror tests cover recovery. The stored-message decoder in `codec.ts` is shared with upstream. |
| Native connection and relay fixes | — | `apps/web/src/main.tsx` triggers auth loading for an already-online client. `surface/bridge/subscribe-from-bus.ts` carries the commentary boundary into the next output lane, and the shared `relay-output-reducer.ts` tracks the separator. |
| HEIF model input | `packages/transcript/src/resource/heif-model-image.ts` owns Discord summary conversion and filename detection. | `packages/conversation-memory/src/thread-service.ts` uses the conversion for Discord. Native `conversation-attachments.ts` recognizes HEIF filenames on binary uploads and uses the shared preview conversion. |
| OpenAI web search and configuration | `packages/web-tools/src/web-search/openai-web-search-provider.ts` owns Responses requests and citation projection. `openai-web-search-model.ts` resolves endpoints. `packages/utils/core-config/openai-web-search.ts` defines the provider and tuning schema. | `packages/web-tools/src/web-search.ts` exports the provider. `default-web-search-providers.ts`, `resolve-provider.ts` and `types.ts` handle registration, errors and provider IDs. `packages/web-tools/src/web.ts` and `web/provider-page-extraction.ts` handle environment and search-only routing. Core config `types.ts` and `v2.ts` wire in the schema, and the Web config generator includes legacy aliases. |
| Compatible image generation | `tool-server/tools/image-script-openai-compatible.ts` owns the image script provider. | The image-generation skill owns the recipe. Provider media routing follows upstream. |
| Origin-session authority and Orchestrate | — | `tool-server/create-tool-server.ts`, `request-control-authority.ts`, `tool-server/tools/surface.ts`, `packages/execution/src/bash-impl.ts`, `apps/tool-bridge/client.ts` and `packages/plugin-runtime/types.ts` carry or use the initiator's session. `tools/agent-targets.ts`, `tools/context.ts`, `tools/orchestrate.ts` and `packages/surface-discord/src/discord-thread-control.ts` own routing and posted-message restrictions. |
| GitHub publication and replacement | — | `packages/surface-github/src/webhook/github-webhook-server.ts` owns publication prompts and redelivery checks. `packages/surface-github/src/github-state.ts` tracks pending interrupts. Permalink generation and UUID derivation are inherited from PRs #35 and #36. |
| Agent and delivery | — | `packages/agent/adapters/ai-sdk/adapter.ts` handles local tool calls and usage. `packages/request-delivery` coordinates delivery and `packages/event-bus/redis-streams-bus.ts` owns subscription shutdown. |
| Core startup and memory diagnostics | `runtime/main.ts` owns startup Result settlement. `packages/utils/isolate-memory.ts` owns the probe and collector, and `runtime/memory-sampler.ts` owns periodic sampling. | `runtime/main.ts` delegates startup and `create-core-runtime.ts` wires the collector, incident diagnostics and sampler. `thread-search-worker.ts`, `thread-materializer-worker-isolate.ts` and `thread-summarization-worker.ts` install responders. The restart watchdog policy is shared. |
| Architecture gate | — | `scripts/architecture/manifest.ts`, `precise-exception-identities.ts` and `boundary-decoders.ts` register Catalina boundaries. `architecture.test.ts` covers the Telegram router consumer registration. |

Earlier evidence lives in the [November 11 inventory](./fork-integration-20261111/README.md) and [October maintenance review](./fork-review-2026-10-22.md).

## Compatibility and security boundaries

Catalina follows upstream's versioned Core configuration and storage migration policy. Telegram and
OpenAI search settings support Core config v2 and v3. V1 remains frozen. Use the documented offline
procedure for legacy blob data and check Native recovery and client compatibility before downgrading.
[Downstream config extensions](../MIGRATIONS.md#downstream-core-config-extensions) ·
[Legacy blob cutover](../MIGRATIONS.md#offline-transcript-and-workflow-blob-cutover) ·
[Native recovery downgrade](../MIGRATIONS.md#native-output-recovery-frontier) ·
[Client compatibility](../MIGRATIONS.md#client-compatibility-release-baseline)

Core Bash and filesystem checks, programmatic workflow policy, and tool-server request capabilities
are application guardrails. External plugins and MCP stdio run in a trusted context. Processes with
the same container UID share filesystem authority. Hostile workloads require an explicit isolation
boundary. Keep the Level 2 server on a trusted network.
[Trust and failure boundaries](../PROJECT.md#trust-and-failure-boundaries) ·
[Storage and UID](./docker-deployment.md#storage-and-uid)

## Branch and upstream sync policy

`main` is the only long-lived branch. Use one short-lived branch per change, such as `feat/`,
`fix/`, `refactor/`, `docs/` or `test/`, and close it out after the PR merges. Verify reachability
and later work before deleting the branch or an unused clean worktree. The lifecycle guide covers
changelog and durable docs, `archive/<old-branch>` tags for selected retired work, and annotated
`milestone/YYYY-MM-DD-short-name` tags for selected merged milestones.
[Before merging](../DEVELOPMENT.md#before-merging) · [After merging](../DEVELOPMENT.md#after-merging) ·
[Retired work and history](../DEVELOPMENT.md#retired-work-and-history)

The automated path preserves upstream history with a merge commit on
`chore/sync-upstream-<run-id>-<attempt>`. Full CI verifies the pinned candidate. A clean pass
fast-forwards unchanged `main`, deletes the candidate branch, and publishes that SHA. Failed CI or
moved `main` leaves the candidate for inspection. Git conflicts use `automation/sync-upstream`
and a human review PR. Scheduled runs wait while it is open. Manual analysis compares the
recorded upstream target with current fork `main` and preserves reviewer commits. A failed
analysis leaves earlier briefs available. After review, only a fully integrated branch can be
deleted for reuse.
[Sync workflow and branch lifecycle](./upstream-sync.md#workflow) ·
[Read-only review authority](./upstream-sync.md#prompt-and-authority)

Preserve fork regression tests and compare behavioral contracts before retiring overlapping
patches. Keep the strict footprint current as shared paths converge.

## Refreshing this inventory

1. Read both live main SHAs with `gh api repos/{owner}/{repo}/commits/main --jq .sha` for each
   repository. Compare the actual trees with `git diff <lilac-sha> <catalina-sha>` and use
   `git merge-base --is-ancestor` to establish what the fork has integrated.
2. Read `gh api --paginate 'repos/stanley2058/lilac-mono/pulls?state=all&per_page=100'` across all
   authors and head repositories. Match contribution provenance, record UTC dates and merge SHAs,
   then verify ancestry and inspect remaining code and tests at both tips.
3. Update both languages and the changelog. Check links and run `git diff --check` and
   `bun run fork:footprint -- --upstream=<lilac-sha> --strict`. The footprint checks
   changes to upstream-owned paths from the merge base. Use the full two-tip diff for the inventory,
   including fork-owned files and any upstream changes beyond that base.
