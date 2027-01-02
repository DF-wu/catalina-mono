# Change history

Start here to find what changed and where the result lives. Current behavior belongs in the linked
guides and source; this file preserves outcomes and references. Follow
[the development lifecycle](DEVELOPMENT.md#change-lifecycle-and-closeout) when adding entries.

On `main`, entries describe integrated work, which may not yet be released or deployed. On a feature
branch, new entries remain proposals until merged. Use one short entry per outcome, newest first:
`**Added / Changed / Fixed / Removed / Retired — name**: outcome. Docs: link. Reference: PR or commit.`
When a PR is available, replace the temporary source-commit reference with its PR link before merging.

## Recent changes

- **Changed — Upstream architecture sync.** Integrated Lilac `27f4706a` with durable answer recovery,
  schedules, persistent local sessions and uncapped service wakes. Native Send Now steers the active
  run from the existing queue. After transcript expiry, [Send Now](docs/native-surface.md#send-now)
  keeps unread messages out of later model prompts. Review [cutover and rollback](MIGRATIONS.md#upstream-sync-189),
  [fork differences](docs/fork-differences.md#upstream-sync-189) and
  [model overrides](docs/core-config.md#model-capability-overrides).
  [#189](https://github.com/DF-wu/catalina-mono/pull/189).

- **Added — T3 workflow completion.** A trusted coordinator can watch one durable T3 workflow
  through timers and retries without spending idle wakes.
  [Usage and limits](examples/plugins/t3-completion/README.md#watch-a-durable-workflow) ·
  [#190](https://github.com/DF-wu/catalina-mono/pull/190).

- **Changed — T3 Code completion.** Docker now enables the image copy by default and leaves
  manual installs untouched. The attach tool requires an existing `t3code` MCP server.
  [Setup, upgrades and opt-out](examples/plugins/t3-completion/README.md#setup-and-upgrades) ·
  [#188](https://github.com/DF-wu/catalina-mono/pull/188).

- **Fixed — OpenAI 12-hour prompt cache.** Model aliases can set `promptCacheOptions.ttl: 12h` over SSE,
  which the previous SDK rejected before sending the request. The default lifetime is unchanged.
  [OpenAI prompt cache lifetime](docs/core-config.md#openai-prompt-cache-lifetime) ·
  [#187](https://github.com/DF-wu/catalina-mono/pull/187).

- **Fixed — Subagent retries.** Concurrent dispatches of one registration now share a run.
  After a restart, a missed automatic steer reaches its follow-up once. It cannot also steer
  the next child in the session. An interrupt also stops a delayed steer from starting a new
  child, even across a restart. Separate sends of the same text still run separately.
  [Recovery](docs/fork-differences.md#automatic-subagent-steers) ·
  [Rollback](MIGRATIONS.md#automatic-subagent-steer-recovery) ·
  [#176](https://github.com/DF-wu/catalina-mono/pull/176), adapted from
  [#184](https://github.com/DF-wu/catalina-mono/pull/184) for
  [issue #182](https://github.com/DF-wu/catalina-mono/issues/182).

- **Fixed — Offline conversations.** Older Catalina tabs can no longer replace newer cached
  replies with an earlier copy. Existing drafts remain available.
  [Browser cache upgrade](MIGRATIONS.md#cached-threads-in-the-browser) ·
  [#176](https://github.com/DF-wu/catalina-mono/pull/176).

- **Fixed — Native Send Now.** If a run ends before delivery preparation succeeds, the message
  returns to its queue position. Later turns wait for the runner to finish with an earlier steer.
  A temporary error reading a receipt or stored attachment, or publishing the next message,
  no longer leaves the previous run blocking the queue.
  [Send Now](docs/native-surface.md#send-now) · [#176](https://github.com/DF-wu/catalina-mono/pull/176).

- **Changed — Upstream sync.** Heartbeats can list configured SSH hosts and run a fixed probe
  that may upload and start the remote runner. Orchestrate help now explains that thread sends
  and interrupts stay on the originating surface. Context help shows how to anchor a Discord
  read at a posted message. Context search accepts a topic alone. Heartbeats and their
  subagents can [list the Native owner's threads and runs](docs/heartbeat.md). Model retries can omit
  attachments. Native adopts Lilac's queue recovery and Web keeps touch prompt navigation
  alongside reading position fixes. Local and SSH commands and file tools now share one runner
  session per host. SSH hosts need a supported runner binary.
  Use Bash for file discovery after removal of `glob` and `fuzzy_search`.
  [Upgrade notes](MIGRATIONS.md#upstream-sync-176) · [Fork differences](docs/fork-differences.md#upstream-sync-176) ·
  [#176](https://github.com/DF-wu/catalina-mono/pull/176).

- **Added — T3 Code completion.** An optional plugin watches an existing T3 run and its delegates
  after a primary request ends, then wakes the originating native or Discord session for
  completion, pending input or a replacement run that needs verification.
  [Setup and handoff](examples/plugins/t3-completion/README.md) ·
  [#186](https://github.com/DF-wu/catalina-mono/pull/186).

- **Fixed — Upgrade tests.** Build the previous release's workflow parser before starting its
  Core, including when its dependencies are already cached.
  [End-to-end scenarios](DEVELOPMENT.md#end-to-end-agent-scenarios) ·
  [#185](https://github.com/DF-wu/catalina-mono/pull/185).

- **Added — Touch navigation in long replies.** Open **Jump to prompt** in the conversation
  header to return to a prompt without scrolling through the reply.
  [Conversation controls](docs/native-surface.md#conversation-behavior) ·
  [#185](https://github.com/DF-wu/catalina-mono/pull/185).

- **Changed — License of fork contributions.** DF-wu's contributions to this fork move from MIT to
  MITNC-1.1 (MIT + No Capture). Code from Lilac Mono stays under MIT with its notice unchanged, and
  versions already published under MIT keep that license. Workspace package manifests inherited from
  upstream keep `MIT` to avoid sync conflicts; the root `LICENSE` defines the scope.
  The [standalone installer](docs/installation.md#run-setup) includes both notices and prints them
  with `--license`.
  [LICENSE](LICENSE) · [README](README.md#license-and-acknowledgements) ·
  [#177](https://github.com/DF-wu/catalina-mono/pull/177).

- **Fixed — Upstream conflict reviews.** Scheduled sync waits for open reviews. Manual analysis
  uses the recorded upstream snapshot and current fork baseline. One review comment keeps the
  last brief visible on failure and shows the new brief after a successful retry.
  [Review snapshots](docs/upstream-sync.md#open-review-snapshots) ·
  [#179](https://github.com/DF-wu/catalina-mono/pull/179).

- **Changed — Code review.** Use Codex as primary reviewer and one included CodeRabbit pass on
  ready code PRs. Disable CodeRabbit automatic approvals and incremental reviews.
  [Review process](DEVELOPMENT.md#code-review) · [Configuration](.coderabbit.yaml) ·
  [#178](https://github.com/DF-wu/catalina-mono/pull/178).

- **Fixed — Upstream conflict analysis.** Pin Claude Code Action to v1.0.298 for
  [GHSA-3p87-cmgv-85j2](https://github.com/anthropics/claude-code-action/security/advisories/GHSA-3p87-cmgv-85j2).
  [Sync guide](docs/upstream-sync.md#custom-model-configuration) ·
  [#178](https://github.com/DF-wu/catalina-mono/pull/178).

- **Changed — Upstream sync.** Integrated upstream Native transcript link repair
  ([Lilac #42](https://github.com/stanley2058/lilac-mono/pull/42), `a2bf4331`), matching the
  runtime behavior already landed in [#170](https://github.com/DF-wu/catalina-mono/pull/170) and
  [#172](https://github.com/DF-wu/catalina-mono/pull/172) while preserving Send Now shutdown,
  `retrySteers`, and Discord mirror display commits. Added upstream's mid-sweep deletion and
  malformed-turn avoidance runtime regressions and consolidated recovery docs.
  [Recovery](docs/native-surface.md#persistence-and-rollback) ·
  [Fork differences](docs/fork-differences.md) ·
  [#174](https://github.com/DF-wu/catalina-mono/pull/174).

- **Fixed — Browser cache checkpoints.** An incremental write no longer patches a cached conversation
  whose stored checkpoint cannot be read. The client replaces the cached conversation in full.
  [Browser cache](docs/native-surface.md#settings-and-updates) ·
  [#175](https://github.com/DF-wu/catalina-mono/pull/175).

- **Fixed — Native conversation actions.** On touch screens, open **…** to settle a conversation
  or discard a draft. Undo restores the previous position on touch and desktop.
  [Conversation behavior](docs/native-surface.md#conversation-behavior) ·
  [#173](https://github.com/DF-wu/catalina-mono/pull/173).

- **Fixed — Native delivered-send lookups.** Transcript repair checks healthy sends and replies
  by key across pages and rejects inconsistent send-group IDs. Immediate sends preserve the
  transcript owner's checkpoint when the origin differs. Maintenance skips work after ingress stops.
  [Recovery](docs/native-surface.md#persistence-and-rollback) ·
  [#172](https://github.com/DF-wu/catalina-mono/pull/172) · Follow-up to
  [#170](https://github.com/DF-wu/catalina-mono/pull/170).

- **Changed — Upstream sync.** Core loads the [Rust workflow parser](DEVELOPMENT.md#workflow-parser)
  at startup. The [Rust architecture gate](scripts/architecture/README.md#permanent-rules) now runs
  the syntax checks. Catalina uses the upstream repeated-condition rule unchanged, accepting its
  [known false positives](docs/fork-differences.md).
  [#171](https://github.com/DF-wu/catalina-mono/pull/171).

- **Fixed — Native transcript maintenance.** Core yields between pages of transcript link repairs
  instead of blocking other connections for a full pass. [Recovery](docs/native-surface.md#persistence-and-rollback) ·
  [#170](https://github.com/DF-wu/catalina-mono/pull/170).

- **Changed — Upstream review.** Use `deepseek-flash` and require source evidence for
  recommendations in [upstream sync reviews](docs/upstream-sync.md#prompt-and-authority) ·
  [#169](https://github.com/DF-wu/catalina-mono/pull/169).

- **Changed — Core speech tools.** The speech plugin shares Core voice transcription settings
  and respects legacy ASR overrides across reloads. The plugin rejects redirects for Core
  `openai-compatible/` transcription. Synthesis accepts OpenAI Audio Speech fields,
  complete SSE responses and raw PCM16. Canonical `input` preserves whitespace. A trusted primary
  agent can use operator-configured Fish free-tier WAV with both per-call attestations.
  The default tool guide shows how to discover both callables and pass audio through Core attachments.
  [Operator guide](docs/core-speech.md) ·
  [Tool guide](packages/utils/prompt-templates/TOOLS.md#optional-speech-plugin) ·
  [PR #167](https://github.com/DF-wu/catalina-mono/pull/167).

- **Changed — upstream integration through `5ab58c15`.** Adopt loopback tool access, authenticated
  reload and detailed health, stricter review and web permissions, and Clerk device sessions. Keep
  Discord mirror reservations on schema 8 and enforce Catalina's Result rules in the Rust analyzer.
  [Upgrade notes](MIGRATIONS.md#tool-server-login-and-review-hardening) ·
  [Fork differences](docs/fork-differences.md) · [#168](https://github.com/DF-wu/catalina-mono/pull/168)
- **Changed — conversation tools.** Use `context` for search, reads and lists, and `orchestrate`
  for actions. Discord reads stay limited to posted messages. Telegram recall keeps its thread IDs
  and offsets. [Upgrade notes](MIGRATIONS.md#context-tool-and-orchestrate-actions) ·
  [Access rules](PROJECT.md#context-and-orchestration) ·
  [PR #168](https://github.com/DF-wu/catalina-mono/pull/168).

- **Added — Native queue Send Now.** Steer an active Native Web run with one of your queued follow-ups
  while keeping the rest of the queue and your draft. Confirmed unread steers return to their
  original queue positions, and later full turns wait for earlier steers to settle. A follow-up
  with a deleted attachment fails independently of the rest of the queue.
  [Native message queue](docs/native-surface.md#send-now) ·
  [Client compatibility](MIGRATIONS.md#native-queue-send-now) ·
  [PR #165](https://github.com/DF-wu/catalina-mono/pull/165).

- **Changed — fork roadmap.** Compare the December 16 Catalina and Lilac main snapshots, document
  the remaining differences, and record the scope and merge SHA of each accepted upstream PR.
  [Fork differences](docs/fork-differences.md) · [繁體中文](docs/fork-differences.zh-TW.md) ·
  [Catalina baseline](https://github.com/DF-wu/catalina-mono/commit/bf5014d6253e3f5626bcd3975b64036128dbbea0) ·
  [Lilac baseline](https://github.com/stanley2058/lilac-mono/commit/c59da0ee362b4896f37f2b65333917327237fda0).

- **Removed — Native browser dictation.** The composer microphone uses Core voice. Retired browser
  transcription settings and shortcuts are ignored on load. Saved active shortcuts keep strict validation.
  [Voice input](docs/native-surface.md#core-voice-input) · [Upgrade behavior](MIGRATIONS.md#voice-input) ·
  [PR #164](https://github.com/DF-wu/catalina-mono/pull/164).

- **Changed — Native streaming sync.** Adopt upstream's bounded text coalescing and shared stored
  message decoder. Recovery removes discarded out-of-order text from SQLite, replay, and tracked
  Discord copies. Recovery also preserves reactions and replacement edits on surviving messages
  and refills tracked Discord copies when a rollback exposes text beyond the old mirror cutoff.
  The mirror clips text at a Unicode code-point boundary.
  The terminal and reference previews join adjacent chunks verbatim.
  [Persistence and rollback](docs/native-surface.md#persistence-and-rollback) ·
  [Downgrade requirements](MIGRATIONS.md#native-output-recovery-frontier) ·
  [PR #163](https://github.com/DF-wu/catalina-mono/pull/163).

- **Fixed — Native startup with long replies.** Core can rebuild transcript links for stored
  replies with more than 128 parts while keeping client replay pages bounded.
  [Persistence and rollback](docs/native-surface.md#persistence-and-rollback) ·
  [PR #162](https://github.com/DF-wu/catalina-mono/pull/162).

- **Changed — Native read aloud.** Long messages start with the first sentence and prefetch
  one segment at a time. PCM playback requests streamed audio, honors each response's sample
  rate and adapts buffering to late audio. [Read aloud](docs/native-surface.md#read-aloud) ·
  [PR #160](https://github.com/DF-wu/catalina-mono/pull/160).

- **Changed — December upstream sync.** Integrate compact Native send controls, Core voice and
  recording attachments, HEIF previews, reply-chain images, and hourly model catalog updates.
  Use the upstream microphone and output menu. Keep browser dictation in More and on its shortcut,
  alongside PCM read aloud and queued-draft restoration.
  [Native guide](https://github.com/DF-wu/catalina-mono/blob/cf71dc1948fc619d31944fade830edb32a55f475/docs/native-surface.md#microphone-dictation) ·
  [Core voice setup](docs/core-config.md#native-voice-input) ·
  [Rollback](MIGRATIONS.md#voice-input) · [Fork differences](docs/fork-differences.md) ·
  [PR #161](https://github.com/DF-wu/catalina-mono/pull/161).

- **Changed — Native composer upstream sync.** Integrate upstream paste and code blocks with
  Catalina’s queued-draft attachment restoration, selection handling, dictation, and speech playback.
  [Native composer](docs/native-surface.md#large-pastes) ·
  [PR #145](https://github.com/DF-wu/catalina-mono/pull/145).

- **Added — Native PCM speech streaming.** Selecting PCM for read aloud starts playback as the
  speech service returns audio. [Read aloud settings](docs/native-surface.md#read-aloud) ·
  [PR #159](https://github.com/DF-wu/catalina-mono/pull/159).

- **Fixed — Native dictation language tags.** Dictation accepts language hints such as `yue` and
  `zh-TW`. [Dictation settings](https://github.com/DF-wu/catalina-mono/blob/cf71dc1948fc619d31944fade830edb32a55f475/docs/native-surface.md#microphone-dictation) ·
  [PR #158](https://github.com/DF-wu/catalina-mono/pull/158).

- **Added — Return queued follow-ups to draft.** Native Web can withdraw a pending follow-up
  into its conversation's composer with its uploaded files. An interrupted withdrawal can
  be retried after reloading the browser or rewinding the conversation. An unchanged draft keeps
  the original command arguments, with unlinked files displayed below the editor.
  [Native chat](docs/native-surface.md) · [PR #157](https://github.com/DF-wu/catalina-mono/pull/157).

- **Added — Safari IME deployment verification.** Identify whether a deployment serves the editor
  fix from #155 and replay the reported full phrase in the composer regression case.
  [Deployment check and reproduction](docs/safari-ime-draft-loss.md#check-the-version-served-by-the-deployment) ·
  [PR #156](https://github.com/DF-wu/catalina-mono/pull/156).

- **Fixed — Upgrade regression comparison.** Load deferred tool output before and after the
  upgrade so the test compares equivalent activity data while retaining the full equality check.
  [CI diagnosis](docs/safari-ime-draft-loss.md#fork-ci-prerequisite-symmetric-upgrade-snapshots) ·
  [PR #155](https://github.com/DF-wu/catalina-mono/pull/155).

- **Fixed — Safari IME draft loss.** Confirming Zhuyin text with Enter preserves the draft when
  Safari deletes and reinserts the composition before React renders. Ordinary Enter sending and
  Shift+Enter line breaks remain unchanged. [Text input](docs/native-surface.md#text-input) ·
  [Diagnosis and reproduction](docs/safari-ime-draft-loss.md) ·
  [PR #155](https://github.com/DF-wu/catalina-mono/pull/155).

- **Changed — Native large pastes.** Adopt upstream's UTF-8 and draft-size attachment rules,
  file numbering, and paste-as-plain-text shortcut. Retire the browser-local threshold setting.
  [Native guide](docs/native-surface.md#large-pastes) ·
  [PR #145](https://github.com/DF-wu/catalina-mono/pull/145)

- **Added — Core speech tools.** Trusted requests can transcribe a local audio file or synthesize
  a reply with independently configured OpenAI-compatible services. The speech CI gate exercises Native
  attachment delivery and checks the examples in both user guides. [User guide](docs/core-speech.md) ·
  [使用指南](docs/core-speech.zh-TW.md) · [Requirements](docs/core-speech-requirements.md) ·
  [Design](docs/core-speech-design.md) · [Build](docs/core-speech-development.md) ·
  [Acceptance tests](docs/core-speech-verification.md) · [Research](docs/research/core-speech-tools.md) ·
  [PR #154](https://github.com/DF-wu/catalina-mono/pull/154)

- **Changed — Native dictation API keys.** Dictation remembers the key for each transcription URL
  on this device. Clear the token field to forget the selected service's key.
  [Dictation setup](https://github.com/DF-wu/catalina-mono/blob/cf71dc1948fc619d31944fade830edb32a55f475/docs/native-surface.md#microphone-dictation) ·
  [PR #153](https://github.com/DF-wu/catalina-mono/pull/153)

- **Added — Native dictation options.** Set the input language, transcription prompt and sampling
  temperature in Dictation settings. [Dictation guide](https://github.com/DF-wu/catalina-mono/blob/cf71dc1948fc619d31944fade830edb32a55f475/docs/native-surface.md#microphone-dictation) ·
  [PR #152](https://github.com/DF-wu/catalina-mono/pull/152)

- **Fixed — Native microphone dictation.** A WebM recording rejected by New API's duration parser
  can now be transcribed with one automatic WAV retry.
  [Dictation setup](https://github.com/DF-wu/catalina-mono/blob/cf71dc1948fc619d31944fade830edb32a55f475/docs/native-surface.md#browser-and-service-setup) · [PR #151](https://github.com/DF-wu/catalina-mono/pull/151)

- **Added — Native read aloud**: play conversation messages with a personal OpenAI-compatible speech
  service. Docs: [read-aloud setup](docs/native-surface.md#read-aloud).
  Reference: [PR #149](https://github.com/DF-wu/catalina-mono/pull/149).

- **Changed — repository normalization (2026-12-02)**: inventoried all 109 PRs, removed 36 remote
  branches and 33 local branches, published five milestone and six archive tags, and preserved active
  worktrees. At that snapshot, the old dirty local main was preserved as `wip/preserved-local-main-20261006`;
  local `main` tracked the pinned remote without switching the WIP checkout. Docs and exact before/after refs:
  [maintenance report](docs/repository-maintenance-2026-12-02.md).
  Reference: published retention tags in the report; documentation recorded in
  [PR #150](https://github.com/DF-wu/catalina-mono/pull/150).
- **Changed — development closeout**: require a change record and durable documentation in each PR,
  then verify the merge, retain selected milestones as tags, and clean up finished branches and clean
  worktrees. Docs: [development lifecycle](DEVELOPMENT.md#change-lifecycle-and-closeout),
  [agent rules](AGENTS.md#work-and-verification), and [PR checklist](.github/pull_request_template.md).
  Reference: [PR #150](https://github.com/DF-wu/catalina-mono/pull/150).

- **Added — Native reply token usage.** View token counts, prompt caching, and timing per assistant
  reply. **Show token usage** controls the display for your account in the current browser.
  [Usage guide](docs/native-surface.md#reply-token-usage) ·
  [Upgrade notes](MIGRATIONS.md#native-deployment-upgrade) ·
  [PR #148](https://github.com/DF-wu/catalina-mono/pull/148)

## Integrated history — through 2026-12-02

This history was assembled against integrated baseline
[`97df54d0`](https://github.com/DF-wu/catalina-mono/commit/97df54d0fe8383c6e96d8501113c87dd7f12ade6).
Guide links below are pinned to verified historical baselines. The preserved root WIP checkout
predated that baseline at the maintenance snapshot. Dates come from the corresponding merge commits in local Git history;
they are not inferred from PR update times. Grouped outcomes use their latest merge date. The [maintenance report](docs/repository-maintenance-2026-12-02.md)
contains every PR, selected milestone tags, retired work, and pending local cleanup.

| Merge date | Outcome | Reference and durable home |
| --- | --- | --- |
| 2026-12-02 | Native composer: opt-in dictation, hold-to-dictate, MP4/base-URL fixes, long-paste attachments, and dictation beside Send | PRs [#124](https://github.com/DF-wu/catalina-mono/pull/124), [#134](https://github.com/DF-wu/catalina-mono/pull/134), [#137](https://github.com/DF-wu/catalina-mono/pull/137), [#144](https://github.com/DF-wu/catalina-mono/pull/144), [#146](https://github.com/DF-wu/catalina-mono/pull/146), [#147](https://github.com/DF-wu/catalina-mono/pull/147); [Native guide](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/native-surface.md) |
| 2026-12-01 | Process RSS is warning-only; per-isolate memory policy remains separate | PR [#143](https://github.com/DF-wu/catalina-mono/pull/143), following [#130](https://github.com/DF-wu/catalina-mono/pull/130) and [#131](https://github.com/DF-wu/catalina-mono/pull/131); [memory diagnostics](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/docker-deployment.md#core-memory-diagnostics) |
| 2026-11-30 | Fork maintenance aligns Telegram attribution and OpenAI search with current upstream owners | PR [#142](https://github.com/DF-wu/catalina-mono/pull/142), following [#133](https://github.com/DF-wu/catalina-mono/pull/133); [current fork differences](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/fork-differences.md) |
| 2026-11-29 | Catalina Mono project name, visual mark, and repository links | PRs [#135](https://github.com/DF-wu/catalina-mono/pull/135), [#138](https://github.com/DF-wu/catalina-mono/pull/138), [#139](https://github.com/DF-wu/catalina-mono/pull/139); [branding guide](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/catalina-mono.md) |
| 2026-11-25 | HEIC/HEIF attachments are converted for model input | PR [#126](https://github.com/DF-wu/catalina-mono/pull/126); [retained fork fixes](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/fork-differences.md) |
| 2026-11-22 | Native conversation search scopes message expansion and reduces SQLite sorting | PRs [#121](https://github.com/DF-wu/catalina-mono/pull/121), [#122](https://github.com/DF-wu/catalina-mono/pull/122); [Native guide](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/native-surface.md) |
| 2026-11-17 | Automatic CodeRabbit review decisions follow the existing OSS review setup | PRs [#104](https://github.com/DF-wu/catalina-mono/pull/104), [#112](https://github.com/DF-wu/catalina-mono/pull/112); [configuration](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/.coderabbit.yaml) |
| 2026-11-16 | SSH termination stops waiting for output held by a ControlMaster | PR [#118](https://github.com/DF-wu/catalina-mono/pull/118); [SSH owner](https://github.com/DF-wu/catalina-mono/tree/13e549640d84578a45e46f346a14fa8000810a52/packages/fs) |
| 2026-11-12 | Persistent Native cache recency remains deterministic across clock ties | PR [#114](https://github.com/DF-wu/catalina-mono/pull/114); [current fork differences](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/fork-differences.md) |
| 2026-11-11 | Native conversations mirror into separate Discord child threads | PRs [#96](https://github.com/DF-wu/catalina-mono/pull/96), [#99](https://github.com/DF-wu/catalina-mono/pull/99), [#103](https://github.com/DF-wu/catalina-mono/pull/103); [recording guide](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/native-discord-mirror.md) |
| 2026-11-11 | GitHub/workflow cancellation delivery uses valid stable UUID identities | Fork [#109](https://github.com/DF-wu/catalina-mono/pull/109) and merged upstream [#36](https://github.com/stanley2058/lilac-mono/pull/36); closed draft [#106](https://github.com/DF-wu/catalina-mono/pull/106) is archived, not merged |
| 2026-11-11 | Reviewed November integration and follow-up completed; legacy blob startup migration retired | PRs [#101](https://github.com/DF-wu/catalina-mono/pull/101), [#102](https://github.com/DF-wu/catalina-mono/pull/102); [domain reports](https://github.com/DF-wu/catalina-mono/tree/13e549640d84578a45e46f346a14fa8000810a52/docs/fork-integration-20261111), whose execution checkpoints are historical |
| 2026-10-23 | Fork integrations follow upstream owners; obsolete watchdog timer injection retired | PR [#93](https://github.com/DF-wu/catalina-mono/pull/93); [integration review](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/fork-review-2026-10-22.md) |
| 2026-10-15 | Image generation adopts upstream's script runner and retains an OpenAI-compatible provider | PR [#91](https://github.com/DF-wu/catalina-mono/pull/91); [current image contract](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/generate-image-openai-compatible.md). The structured tool below is historical and superseded. |
| 2026-10-12 | Verified upstream candidates, conflict analysis, notifications, and workflow-capable review token | PRs [#84](https://github.com/DF-wu/catalina-mono/pull/84), [#86](https://github.com/DF-wu/catalina-mono/pull/86), [#87](https://github.com/DF-wu/catalina-mono/pull/87), [#90](https://github.com/DF-wu/catalina-mono/pull/90); [sync guide](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/upstream-sync.md) |
| 2026-10-06 | Active-input compaction protection and compatible-provider tool-image handling | PRs [#82](https://github.com/DF-wu/catalina-mono/pull/82), [#81](https://github.com/DF-wu/catalina-mono/pull/81), [#83](https://github.com/DF-wu/catalina-mono/pull/83); [retained fork fixes](https://github.com/DF-wu/catalina-mono/blob/13e549640d84578a45e46f346a14fa8000810a52/docs/fork-differences.md) |

At the maintenance snapshot, open [#145](https://github.com/DF-wu/catalina-mono/pull/145) (upstream integration) and
[#149](https://github.com/DF-wu/catalina-mono/pull/149) (read aloud) were not included as completed features.

## Historical baseline — 2026-10-06

This is a navigation baseline for capabilities already documented at
[commit 3645dcc5](https://github.com/DF-wu/catalina-mono/commit/3645dcc5), not a reconstruction of every
earlier PR or a claim that these capabilities shipped on this date. Uncommitted work is excluded.
Existing upstream contribution history remains in
[fork differences](docs/fork-differences.md#upstream-contributions).

| Outcome | Durable home | Historical reference |
| --- | --- | --- |
| Telegram surface, router alignment, and conversation memory | [Telegram guide](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/telegram-surface.md), [capability comparison](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/telegram-feature-parity.md) | PRs [#45](https://github.com/DF-wu/catalina-mono/pull/45), [#75](https://github.com/DF-wu/catalina-mono/pull/75) |
| Structured image generation and compatible-provider routing | [Image generation](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/generate-image-openai-compatible.md) | PRs [#47](https://github.com/DF-wu/catalina-mono/pull/47), [#76](https://github.com/DF-wu/catalina-mono/pull/76) |
| OpenAI web search provider | [Web search](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/web-search-openai.md) | [Baseline commit](https://github.com/DF-wu/catalina-mono/commit/3645dcc5) |
| External image/video plugin example | [Custom media plugin](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/examples/plugins/custom-media/README.md) | PR [#30](https://github.com/DF-wu/catalina-mono/pull/30) |
| GitHub reply permalinks, now accepted upstream | [Reply permalink contract](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/github-reply-permalinks.md) | Fork PR [#78](https://github.com/DF-wu/catalina-mono/pull/78), upstream PR [#35](https://github.com/stanley2058/lilac-mono/pull/35) |
| Native Web surface, installer, and optional computer-use desktop | [Native surface](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/native-surface.md), [installation](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/installation.md), [computer use](https://github.com/DF-wu/catalina-mono/blob/3645dcc56e2692b7e700b96faddf78bb13b978b3/docs/computer-use.md) | [Baseline commit](https://github.com/DF-wu/catalina-mono/commit/3645dcc5); inherited capabilities, not fork-only claims |

The broader current-system map is [PROJECT.md](PROJECT.md). Find all operational guides in
[the documentation index](docs/README.md).
