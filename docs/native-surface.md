# Native surface

The native surface runs inside Core. It owns `native-surface.db` independently of Discord and serves
the web app, authenticated HTTP bootstrap, file endpoints, and typed oRPC over WebSocket or HTTP+SSE. A native
thread is a session. Messages start work without a mention or active-channel mode.

The DF fork can optionally [record new native user-surface messages to Discord](native-discord-mirror.md)
using an owner-provisioned webhook. Recording is disabled by default and does not backfill history.

Use [Local setup](#local-setup) and [Clerk](#clerk) to configure access, [Settings and updates](#settings-and-updates)
for runtime settings, and [Persistence and rollback](#persistence-and-rollback) before upgrading.
The container console is covered under [Temporary operator console](#temporary-operator-console).

## Text input

On desktop, Enter confirms an active IME composition (including macOS Safari Zhuyin) without
clearing the draft. After composition finishes, Enter sends the message and Shift+Enter adds a line
break. The composer synchronizes consecutive editor updates even when Safari briefly deletes and
reinserts the same text during confirmation. See the [Safari IME diagnosis and reproduction](./safari-ime-draft-loss.md)
for the observed event sequence, regression test, and verification limits.

## Read aloud

In **Settings → Settings → Text-to-speech**, enter the details of your OpenAI-compatible speech service.

| Setting | Value |
| --- | --- |
| Speech URL | Enter an API base such as `https://tts.example.com/v1`, or a complete URL such as `https://tts.example.com/v1/audio/speech`. Catalina expands exactly `/v1` and `/v1/` to `/v1/audio/speech`. Other paths go to the service as entered. Clear the URL to disable read aloud. |
| Model and voice | Enter a speech model ID that your service accepts. The voice defaults to `alloy`. Enter any voice ID supported by your model. |
| API key | Enter the speech service's bearer key if required. |
| Speed and format | Speech generation speed defaults to 1× and accepts values from 0.25× to 4×. MP3 is the default. Choose WAV, Opus, AAC, or FLAC if supported by both the service and browser. Choose PCM for streaming from a compatible service. |
| Instructions | Optionally describe tone, pacing, or pronunciation for models that support speech instructions. Leave this empty for models that reject the field. |

Catalina saves the URL and synthesis options for your account and installation in this browser.
The key stays in the current tab's memory. Reloading, signing out, switching accounts or
installations, and changing the speech URL clear the key.

In a conversation, select **Read aloud** (speaker) in the toolbar beside Copy, Copy link, and
reactions. Catalina sends readable text from that message to your service and plays the returned
audio. This works for both user messages and finished assistant replies. Links contribute their
visible labels, and the reader skips fenced code, tables, and attachments. For messages longer
than 256 characters, Native requests the first sentence or line separately when possible. It
groups the remaining sentences and sends at most 4,096 characters per request. During playback,
it requests up to one segment ahead. Stopping or switching messages cancels both requests. Select
**Cancel speech generation** while loading or **Stop reading** during playback. Starting a different
message replaces the current one. Leaving the conversation stops playback. If the browser blocks
automatic playback, select **Play generated speech** to start the audio it already received.

### Speech service connection

- Use the final HTTP(S) endpoint. Catalina rejects URL credentials, queries, fragments, and redirects.
  Keys require HTTPS, with HTTP allowed for `localhost`, `127.0.0.1`, or `[::1]`. The speech request
  sends the service key as `Authorization: Bearer …` and omits cookies and the referrer.
- The browser sends the selected text directly to the service only when you request playback.
  Reachability depends on the device running your browser. Check mixed-content and local network
  permissions when a secure Native page calls a local service. Text and audio retention on the
  service depends on its operator.
- For a different service origin, allow the Native application's exact origin, such as
  `https://chat.example.com`. The service's CORS preflight must allow `POST` and `Content-Type`,
  and `Authorization` if you use a key. The speech response also needs the CORS origin header.
  [Browser CORS documentation](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS).
- For HTTP 401 or 403, check the key and its model access. For HTTP 404, check the full route
  and model ID. For HTTP 400 or 422, check the voice, speed, format, and optional instructions
  against the service's supported options. If audio cannot play, try MP3 and verify that the
  endpoint returns audio bytes.

The browser posts JSON with `model`, `input`, `voice`, and `response_format`, adding custom
`speed` and `instructions` when set. The request shape follows the
[OpenAI Create Speech API](https://developers.openai.com/api/reference/python/resources/audio/subresources/speech/methods/create).

For PCM, Catalina also sends `stream_format: "audio"` and plays raw, signed 16-bit little-endian
mono samples with Web Audio. Playback starts with 20 ms of audio or the final shorter block.
If playback runs out of samples, the player adjusts the restart buffer to recent delays, up to
150 ms. [OpenAI speech output formats](https://developers.openai.com/api/docs/guides/text-to-speech#supported-output-formats)

The player reads each segment's sample rate (8,000–96,000 Hz) from a `rate` or `sample_rate`
parameter such as `Content-Type: audio/pcm;rate=16000`, or from `X-Sample-Rate`,
`X-Audio-Sample-Rate` or `X-MOSS-Sample-Rate`. Cross-origin services using custom headers must
expose them to the browser with `Access-Control-Expose-Headers`. For `audio/pcm`, generic
`application/octet-stream` or missing content types, the default is 24 kHz. An `audio/l16`
response must declare both a sample rate and little-endian byte order. The player rejects
conflicting rates and incompatible channel counts.

The per-message speaker control and speech-oriented text preparation draw on Open WebUI. Open WebUI and
LibreChat configure their hosted speech providers on the server.
[Open WebUI TTS guide](https://docs.openwebui.com/features/chat-conversations/audio/text-to-speech/openai-tts-integration/) ·
[LibreChat speech configuration](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/speech).

## HEIF attachments

Native Web shows a WebP thumbnail and a JPEG viewer preview for supported HEIC and HEIF uploads.
Downloads return the original bytes. Core prepares a bounded PNG or JPEG for stored model input and
Native summaries, including uploads labeled as binary by the browser when their HEIF filename and
verified content identify the image. On conversion failure the model receives attachment metadata.
Use `resource.materialize` to retrieve the original resource. Discord conversation summaries retain
their bounded JPEG conversion for attachments read from Discord.

The Core container image includes ImageMagick. When running Core from source, put ImageMagick 7's
`magick` on Core's `PATH` and check that `magick -list format` reports HEIC read support.

## Local setup

Build the web assets with `bun run build:web`. Enable the surface in a version-3 (or existing version-2)
`core-config.yaml`:

```yaml
surface:
  native:
    enabled: true
    installationId: my-lilac
    host: 127.0.0.1
    port: 8789
    publicUrl: http://localhost:8789
    allowedOrigins:
      - http://localhost:8789
    auth:
      provider: local
      ownerId: owner
```

Set `LILAC_NATIVE_LOCAL_USERNAME`, `LILAC_NATIVE_LOCAL_PASSWORD_HASH` and
`LILAC_NATIVE_SESSION_SECRET` in the existing process environment or credential configuration. The
password hash must use Argon2id; the session signing secret must contain at least 32 bytes. Keep these
values outside core-config and source control. Local authentication has one configured owner and no
user creation endpoint. Restarting Core invalidates its local sessions.

Start Core normally and open `http://localhost:8789`. Discord credentials are optional when the native
surface is enabled. The listener defaults to loopback and remains disabled on existing installations.
Native web uses port 8789 by default; GitHub webhooks use 8787 and the operator console uses 8788.
For a remote installation, put the native listener behind HTTPS and set `publicUrl` and
`allowedOrigins` to the externally visible origin. Auth uses the configured public URL; arbitrary
forwarded headers cannot change it.

Local login allows five failed attempts per minute for each client address. When the direct connection
comes from a private address, Core takes the client address from the last `X-Forwarded-For` entry, so the
reverse proxy must append it. Without that header, all clients behind the proxy share one limit. Core also
allows at most 100 failed attempts per minute through a proxy that supplies a valid address in that header, in
case it passes on forged addresses. Public IPv6 clients share a limit per `/64` network.

For frontend development, run `bun run dev:web`. It starts the deterministic browser fixture and Vite
on free ports and prints the web URL, login and seeded thread links. `--replace` stops the dev servers on
ports 5173 and 8789 and starts there instead. `--clerk` uses Clerk authentication with the keys in
`apps/web/.env.local` and prints a single-use sign-in link; `--clerk-owner <user_id>` picks the owner
when the Clerk instance has more than one user.

The first browser-fixture launch generates a local database snapshot under
`.cache/native-browser-fixture`. Later launches copy it into a fresh temporary directory and refresh
relative timestamps. Dev-session changes never modify the snapshot. Changes to the seed, Core/shared
source, dependency lockfile, or Bun version generate a new snapshot automatically and prune all but the
five newest. Remove `.cache/native-browser-fixture` to discard saved snapshots. Authentication and
workflow views are initialized separately on each launch; the snapshots contain only generated chat data.

To develop against a real Core installation, run `bun --cwd=apps/web run dev`. Vite proxies `/api` and
WebSocket upgrades to `http://127.0.0.1:8789`; `LILAC_WEB_BACKEND_URL` overrides that development
target. Add the development origin, normally `http://localhost:5173`, to `allowedOrigins`.

## Clerk

**Use an invite-only Clerk application for Lilac.** Clerk defaults to open signup; Lilac's
sign-in-only screen does not change that application-wide policy. Neither the installer nor Core
configures it for you. Follow Clerk's [access-mode documentation](https://clerk.com/docs/guides/secure/restricting-access#invite-only)
to select Invite-only before exposing the native web app.

Choose Clerk per installation with `surface.native.auth.provider: clerk`. Configure the owner's native
`ownerId`, Clerk `ownerProviderUserId` and `clerkIssuer`. Browser sessions do not require a `clerkOAuthClientId`. Set
`CLERK_SECRET_KEY` and `CLERK_PUBLISHABLE_KEY` in the server environment. `CLERK_JWT_KEY` is optional.
Only the publishable key reaches the browser. The web build does not embed installation credentials.

Settings → Account embeds Clerk's profile and security controls, including connected accounts.
Local-password installations keep the name and avatar editor. Thread preferences and the access
summary are in Settings → Options.

### Clerk session lifetime

After a Clerk sign-in, Core issues its own session in an HttpOnly cookie. The session lasts 90 days and
extends while the device is in use, so Clerk's session limit (7 days on its free plan) does not sign a
device out. Sessions survive Core restarts. Chrome caps every cookie at 400 days, which extending resets.

Settings → Account lists the devices that hold a session, named from their browser and system, with their
last use accurate to about an hour. Safari on iPad identifies itself as macOS.

Core asks Clerk once a day whether the account still exists and is not banned. A deleted or banned account
loses its sessions at that check, up to 25 hours after its last one. If Clerk is unreachable the session
continues and Core checks again later. Revoking a session in Clerk's dashboard or profile page does not end
the Lilac session on that device. Use the sign-out buttons in Settings → Account instead. They end the Lilac
session and the device's Clerk session and remove its push subscription, for one device or for all of them.
Signing out one device also ends the account's Clerk sessions and push subscriptions that belong to no listed
device, because they could be that device's. A listed device restores its own push subscription when it next
connects. A browser that has not opened Lilac since the upgrade is not listed yet and signs in once more.

Clerk's profile controls need a live Clerk session, so Settings → Account can ask for another sign-in while
the rest of Lilac stays signed in.

### Clerk accounts and enrollment

Clerk account creation and Lilac enrollment are separate steps:

1. Create the account through Clerk, or have the invitee complete Clerk's
   [invitation flow](https://clerk.com/docs/guides/users/inviting) using its Account Portal. Lilac has
   no sign-up page to use as an invitation destination.
2. The configured owner signs in to Lilac and adds the existing Clerk user ID in Settings → User,
   choosing Restricted or Full access. Accepting an invitation or signing in does not enroll an
   account; Core rejects accounts missing from its native user directory.
3. Share existing threads separately with read or edit access.

The configured `ownerProviderUserId` is enrolled automatically with owner and full tool access.
Use the intended end-user account from the same Clerk instance as the configured keys and issuer;
a Clerk Dashboard or CLI administrator login does not itself identify the Lilac owner. Clerk
organization membership and roles do not grant Lilac permissions.

When changing the web domain or using Vite, update Lilac's `publicUrl` and `allowedOrigins` as
described in [Local setup](#local-setup). Core checks the browser session's authorized-party origin
against `allowedOrigins`; a successful Clerk sign-in alone does not establish Lilac access.

The owner sees all threads and config. Other users see only their threads. Restricted users can
operate threads they started but cannot edit another starter's thread. Runs use the starter's tool
and data authority. Human author attribution remains separate.

Invite only people trusted to use this Core installation. Thread sharing controls native UI access
and modification, but agent conversation search and automatic recall can read other retained native
threads and allowlisted Discord conversations. Runs in restricted safety mode search and recall only
their own conversation, but a trusted run can still read what a restricted user wrote. See [Surface tools](#surface-tools) for the retrieval scope.

## Settings and updates

Settings > Deployment > Transport applies to all native web and TUI clients:

- **Auto (default)** tries WebSocket first. A failed upgrade or a handshake that exceeds the
  ten-second connection deadline falls back to HTTP+SSE for that connection. Each reconnect tries
  WebSocket again.
- **WebSocket** uses WebSocket without fallback.
- **HTTP+SSE** sends RPC calls over HTTP and streams each active subscription over SSE.

Saving a different policy reconnects active clients with their existing replay checkpoints and command
receipts. The setting persists in the native deployment record. Older records default to Auto.
Both transports use the same authentication and authorization. The computer-use viewer retains its
separate binary WebSocket.

HTTP RPC uses POST under `/api/rpc/`. Allow streaming responses through the reverse proxy, disable
response buffering, and permit idle intervals longer than the 15-second SSE keepalive. HTTP/2 is
recommended for multiple tabs and subscriptions. Each watch has its own SSE response; this is not a
single multiplexed event connection. HTTP presence uses the existing 60-second heartbeat expiry.


The owner manages title generation, response streaming, old-message selection age, storage retention,
and whether cross-thread sends trigger a run in Settings > Deployment. These settings persist in the
native database. With config v2, Core imports existing `surface.native` values once when it creates the deployment
record. Later YAML edits do not override database settings. Before switching a customized installation
to v3, start with v2, verify Settings > Deployment, then remove the five YAML settings. V3 rejects
those keys. Fresh v3 installations use deployment defaults. See [configuration upgrades](core-config-migrations.md#upgrade-procedure).
Saves reject stale revisions. New title jobs, output attempts, selections, and retention passes use
the latest settings; active output attempts keep their original streaming mode.

Native `surface.messages.send` defaults to `triggerRun: false`. Core queues the message until the
sender finishes and the destination is idle, without starting a destination run. Pass `triggerRun: true`
only when the destination agent should respond, subject to the deployment's cross-thread execution
setting. Heartbeat always queues. `silent` independently controls notifications.

Core and MCP configuration editors are also owner-only. Save validates and atomically updates the
selected file, using revisions to reject concurrent edits. Core keeps its existing reload behavior. MCP
Save writes the document; Reload applies it through the existing MCP registry. The UI does not edit
`.env` or credential files. Listener and authentication settings take effect when Core restarts.

Add server in the MCP editor walks through the connection, its credentials (none, an access token
header, or OAuth for remote servers; environment variables for local commands), and a connection
check. It writes only the new `servers.<id>` entry and keeps other unsaved form edits. For OAuth servers,
and for saved OAuth servers that need sign-in, the owner opens the provider's page from the dialog. Core
receives the callback at `<publicUrl>/api/mcp/oauth/callback`, stores the tokens, and reloads that server.

The owner can change the agent's display name and upload a PNG, JPEG, WebP or GIF avatar up to 2 MiB.
These settings persist in the native service-user record; the service identity remains `lilac`.
Authenticated participants see the same identity across threads. Avatar URLs include a content
revision and use the browser's private cache; changing the avatar changes its URL.

The browser caches versioned app assets and scoped conversation projections separately. Private
API responses never enter the service worker cache. Logout clears cached conversation data. An app update
offers a Reload button; drafts remain on the device until sent or cleared. If a stored conversation
checkpoint cannot be read, the next update replaces the whole cached conversation instead of patching it.

## Conversation behavior

New conversation opens a local draft. Typing or attaching files adds it to the sidebar; the server
thread is created on the first Send. Draft text survives reloads, while unsent files must be reattached.
The composer supports basic Markdown formatting. On desktop, Enter sends and Shift+Enter adds a
line break. On touch devices, Enter adds a line break and the send button submits the draft.
Attachments appear as inline file chips. Drafts restored after reload require missing files
to be reattached or removed before sending. Sidebar rows show the starter and activity time.
A completed indicator remains until the latest settled turn is visible in the foreground tab.
Working and failed runs have separate states.

On touchscreens, the conversation header shows **Jump to prompt** when the outline has at
least one entry. The outline skips empty turns and standalone posts from Lilac. Tap the list
icon, then tap a prompt to bring it to the top of the reading area.

Up to 16 entries appear together, newest first. In longer histories, the first page starts at
the last visible turn or the nearest listed turn before it. Tap **Earlier** or **Newer** to
browse one page at a time. Tap outside to keep your place or use **Scroll to end** after a jump
to return to the latest reply. On desktop, hover over the left rail to preview a turn and click
to jump.

On a screen without hover, tap **…** beside a conversation to see its title and actions, including
**Settle**, **Unsettle** and **Discard draft** when available. Tap **Cancel** to leave it unchanged.
Hold the row to reorder it. On desktop, hover or focus the row for quick actions, or open its context
menu. After settling, you have about six seconds or until your next move in this sidebar to choose
**Undo**. It tries to restore the section and position shown here before settling, including a pinned
position. If you move the same conversation in another tab or device before this sidebar refreshes,
**Undo** can overwrite that move. If the saved neighbor changes sections, **Undo** can fail.

Settling or archiving a conversation stops its background jobs without telling the agent, as deleting
it does. Settling is a per-user preference, so it stops jobs only when that person has edit access.
Moving a conversation back does not restart them.

The thread's response model applies to new full turns. Active runs retain their selected model.
With config v3, **Response model** searches configured aliases and the provider catalog. Open the
picker to choose a reasoning level for the current model. Favorites belong to the user. Reasoning
belongs to the thread and resets to the new model's default when the model changes. Favorites
do not restrict models available to delegated agents. Subagent rows show the task, permission profile,
and executing model, including changes after fallback.

During an active run, the send button defaults to **Steer**. On desktop, hold Ctrl (Cmd on macOS)
while clicking send or pressing Enter to queue a full turn. On desktop and touch, open **Send options**
and choose **Queue follow-up** or **Steer**, then press the send button. The selected mode applies
until you change it or switch drafts. **Interrupt run** in the menu keeps your unsent draft. With an
empty draft, the send button itself becomes **Interrupt** when work can be canceled. A steer that
arrives after the run stopped reading input becomes a follow-up. Interrupting drops queued follow-ups.

Use **Return to draft** on your own queued follow-up to edit it in the same conversation. Clear or
send any current draft first. The action restores the message and its
files after their uploads finish, then focuses the composer. If Core already prepared the follow-up
for delivery, the action reports that the message left the queue. If a response is interrupted,
reopen the conversation and choose **Retry return to draft**. Recovery follows the signed-in
account and conversation in the same browser profile, including after closing the tab. It depends
on the browser retaining its site data. Starting a withdrawal requires writable browser draft
storage. If another tab finishes the same withdrawal, retry opens its saved draft. A completed
withdrawal can be retried after a rewind while the conversation and files remain accessible.
Files without inline links, or whose chips would exceed the text limit, appear below the editor.
A restored message keeps its original text and command arguments until you edit the text or
choose another command. A confirmed denial or missing input clears its retry so you can return
another queued message. Queued entries can also be removed individually.
Custom commands sent during an active run automatically queue as follow-ups, including when the
composer was set to steering. They use the selected next-run model and execute at the start of that
new full turn.

Rewind targets a full user turn. It cancels active work, removes that turn and later history, and puts
the original text into the composer. Steering messages are not rewind targets. Rewind does not undo
external tool effects.

Attachments upload over HTTP. Sending accepts the message while upload continues; execution waits
for all file resources. Resource access follows the file's original thread, including when another
thread references it. Text previews return at most 64 KiB, with a truncation indicator for larger
files and an error for binary data. Local and SSH filepath previews read only that prefix of the
latest file and show an error when it is gone.

Markdown links and images accept retained `resource://r1_<128-bit-id>` references. They use the
authenticated resource endpoint and preserve the original resource's access rules. Transient
`resource://t1_` references and explicit SSH URIs are not supported in Markdown.

Settings > Deployment controls response streaming for the instance. Paragraph publishes text at
blank-line boundaries. Full publishes the buffered text at model-step completion or tool handoff. Clients never receive token-by-token text.
Compaction and activity remain explicit display events. Native structured questions use web question
cards; the TUI has no answer controls.

Activity rows leave tool output on the server and carry only the first 256 characters of thinking
text, which titles the row. The row records the full length of what it left out in `omitted`, and
opening the row loads the text with `streams.activity`. Tool details stay in the row because row
titles are built from them. A
subagent's stream stores each exchange as its own turn, so its panel loads earlier exchanges as the
reader scrolls up to them.

Old-message selection and storage retention are separate settings:
`oldMessageSelectionMaxAgeMs` and `storageRetentionMaxAgeMs`. Both default to `null`, which disables
them. Replay history has its own bounded retention; an expired replay cursor replaces the visible
window and leaves older history available for hydration.

### Large pastes

An ordinary paste becomes a text attachment when its UTF-8 size reaches 32 KiB or when
pasting it inline would take the serialized draft over the separate 65,536-character limit. The
composer chooses an unused name such as `pasted-text.txt` or `pasted-text-2.txt`. Use Ctrl+Shift+V
(Cmd+Shift+V on macOS) to paste plain text inline. The draft limit still applies. New paste
attachments appear inline when editing a returned follow-up. Restored files displayed below the
editor stay there.

### Reply token usage

Select the information icon under an assistant reply to see its token counts, cache usage, time to
first text, and average output speed. Average output speed includes model and tool waits during the
run. A dash means the provider did not report that field. Older replies may have no summary.

Under Settings > Thread, turn off **Show token usage** to hide the icon. The preference defaults to
on and is saved for your account in the current browser.

### Send Now

On desktop and touch, select **Send Now** next to **Return to draft** below your queued follow-up.
Core sends that message as a steer to the active run using its full text, attachments, and skill
selections. The run keeps its model and reasoning settings, the other queue entries keep their
order, and your composer draft stays in place.

The action requires edit access, a follow-up you authored in this conversation, and ready
attachments. Commands go through their normal queue, and question replies use the question
controls. The button is available in Native Web.

If another tab claims or withdraws the entry first, Core reports a conflict and Web refreshes the
queue. If the run has already changed, the entry follows its normal queue. After acceptance, a
confirmed unread steer can return to its original queue position while the entry and permissions
remain valid. Maintenance retries a steer that failed before durable preparation under its
original delivery ID while its target is active. After the target ends, a steer with no
publication or delivery record can return to its queue position, even if Native preparation
already assigned it a turn. Maintenance retries prepared publications and stops starting new
retries when Core begins shutting down. The agent drain can proceed while a publication is in
flight. Core waits for those publications before closing the request bus and Native storage.
After the target ends, Core can close a published steer that the runner has yet to accept and
return the input to its queue position. A later full turn waits for an earlier unresolved steer
to settle. The active run can finish while the runner is still handling that steer.
Core retains terminal records and publication receipts while the Native steer is unresolved,
including when Native is disabled on the same data directory.
A remaining receipt identifies a pruned delivery and prevents replay.
The runner records unread outcomes when it can verify the input was never applied, including
when a clean shutdown leaves a newly accepted steer before projection. After an abrupt stop,
an accepted steer with an ended target and no durable unread evidence is never sent again.

If an attachment is deleted before a queued follow-up runs, Send Now becomes unavailable for
that entry. Core marks the affected follow-up failed at admission and continues processing the
queue. A separate upload can still complete when another attachment in the follow-up disappears.

Deploy Core and its Web bundle together. [Send Now RPC](#send-now-rpc) ·
[Upgrade compatibility](../MIGRATIONS.md#native-queue-send-now)

## Conversation links

Use **Copy link** in a native conversation card's context menu, or right-click a native or Discord
message's copy button. A normal click still copies the message content. Paste a copied link into the
composer to insert an inline reference with the conversation's icon and title. Missing titles fall
back to the session ID. Title autocomplete is not included.

Click a reference to open a read-only tab in the right panel. Message links highlight the source
message and allow paging toward older and newer messages in its conversation. Session links open
at the latest messages. The context menu offers **Open in main view**, **Copy link**, and **Open in
Discord** where available. A response split across Discord messages links to its first source
message. Rows without a source message offer **Copy conversation link** instead.

Native previews update while open. Discord previews use retained agent history, not a live channel
fetch. Missing messages keep an external-open fallback. Existing membership and owner-only external
history rules apply to links. The agent receives session coordinates for session links, and the
conversation thread ID plus source message coordinates for message links when locally resolvable.
Core expands visible text and attachment metadata under the thread starter's authority, sharing a
12,000-character budget across previews. Message links preview that message; session and inclusive
range links page backward, preferring recent content. A range fixes its endpoints, while reads reflect
retained edits. Attachment bytes are not fetched by reference expansion.

## Rich content and previews

Select assistant text to create an `lilac-citation://v1/quote` reference with an optional comment.
Core expands valid citations into quoted context for prompts, follow-ups, and steering. The quote and
comment remain usable if the source changes or disappears. Encoded and expanded inputs must each
fit the existing 65,536-character limit.

Agents can publish an HTML page with a fenced `html-preview-file` block containing one file path.
At turn completion or failure, Core reads that one file with the file access of the run that wrote
the reply and saves it as a native upload. A restricted run, or any run in a thread whose starter
is restricted, reads only from its own session directory. Core does not follow the page's references, so local assets must already be inlined;
the visualize skill's build helper inlines local scripts, stylesheets, and images. The authenticated
preview uses a sandboxed opaque origin with scripts, forms, and popups enabled. Remote scripts may
load. Deleting the thread removes its preview records. A missing or unreadable source records a
failure instead of a saved page.

The built-in `visualize` skill is native-only. Custom skills can declare a nonempty `surfaces` list;
invalid lists cause the skill to be skipped. Skills without it remain available across surfaces.

## Core voice input

Tap **Voice input** to record, then select the checkmark to add the result to the draft. Select
**Cancel voice input** to discard the take. Right-click the microphone or checkmark, touch and hold
either button, or focus it and press Shift+F10 to change the output. The icons show the current mode
and the browser remembers the selection for that site. A fresh preference starts at **Text only**
when Core transcription is configured. Without a transcription model, **Audio only** is available
where the composer accepts attachments.

| Mode | Finish action | What happens |
| --- | --- | --- |
| **Text only** | **Insert transcript** | The browser uploads the WAV to Core for transcription. The returned text goes at the cursor. |
| **Text and audio** | **Insert transcript and attach recording** | The browser requests transcription and adds the WAV to the draft. An attached WAV stays in the draft if transcription fails. |
| **Audio only** | **Attach recording** | The WAV goes into the draft through the ordinary attachment path. This mode skips transcription and cleanup. After you send, an audio-capable model can receive the recording when its input rules allow it. Other models can request the resource. |

Adding a recording to an existing conversation starts staging the upload to Core when you attach
it, before you send the message. In a new local draft, the file stays in the browser until you
first send and Core creates the conversation.

In the two text modes the browser sends the recording to the signed-in Native session at
`POST /api/voice/transcriptions`. Core sends the audio to the operator's speech-to-text provider using
Core's configured credentials. When cleanup is enabled, Core sends the returned transcript as text to the cleanup model,
which may use another provider. Cleanup is enabled by default when transcription is configured and
uses the `fast` slot. Select **Skip** during cleanup to insert the raw transcript for that take.
Cleanup failure also inserts the raw text. [Core configuration and provider setup](core-config.md#native-voice-input)

Core voice records up to 10 minutes of mono WAV at 16 kHz, or the microphone's sample rate if lower.
The transcription route accepts up to 25 MiB, allows up to 120 seconds for the provider call, and
returns at most 50,000 characters. Cleanup has a 30-second deadline. A no-speech result discards
the take, and an oversized take produces an error without a retry. For other failed transcriptions,
the browser keeps the take while the error is open so you can retry or discard it. Review the draft
before sending.

Operators can verify each route with a non-sensitive take and a test provider. With the Core
speech-to-text model blank, check that **Audio only** adds a WAV and uses the ordinary upload path.
With the model set, check that **Text only** inserts editable text and **Text and audio** adds the
file as well. Inspect the request destinations in browser developer tools. If Core cannot receive a take, check
that the reverse proxy permits the transcription request and its body size.
[Voice upgrade and rollback](../MIGRATIONS.md#voice-input)

## Permanent direct conversation

Each human user has one private direct conversation entry below Search, above the ordinary queues.
The entry and the conversation header show the agent's avatar and display name. The entry also
shows the last activity time, a one-line preview of the latest text message, and the working timer
while a reply runs.
Bootstrap creates it on first use. Its history stays available indefinitely. Sharing, renaming,
archiving, deletion, and storage-retention cleanup do not apply to this conversation.
The latest full user turn can be rewound after completion, failure, or cancellation, until its
settlement time plus "DM timestamp gap (ms)". Active runs and pending inputs block rewind, as do
messages from outside the exchange anywhere in the removed history. Each rewind restores the prompt
and attachments to the composer. Earlier turns can then be rewound while their original settlement
times remain within the window. Rewind does not undo tool effects.

Deployment settings expose "DM context gap (ms)", initially 7,200,000 ms. A request's context starts
at the first visible turn after the most recent pause longer than the gap. Delivered heartbeat and
surface messages participate in the same time group as human messages and primary replies. The gap
runs from a reply's completion or a delivered post's timestamp to the next message. The start stays
fixed while the conversation continues, so the model sees a
stable prefix. A request sent after a longer pause starts with no earlier history. Automatic or manual
compaction bounds a long session. Older messages remain searchable by their owner. An owner account cannot browse another user's DM.
The agent receives a brief instruction to follow the current topic in a mixed-topic conversation.
Delivered posts in that group enter the next primary request in timeline order without starting a run
themselves. Existing posts are included from retained display history; no database migration is needed.

The DM shows a timestamp above the first turn and above any turn sent at least "DM timestamp gap (ms)"
after the previous one, initially 1,800,000 ms, or on a new day. The turn where the selected context
starts adds a list-start icon to its timestamp, with a "Context starts here" tooltip. The marker reflects the next request when idle and the
current request while running. Messages represented by a summary have a tooltip.
During a reply the context refreshes once per second to reflect compaction. `/compact` summarizes
current model context through the existing compaction engine, even when automatic compaction is off.
It preserves the displayed messages and queues behind a running reply. It accepts no arguments,
skills, or attachments. Recent direct messages survive a shortened gap that excludes an older summary.

## DM links and agent delivery

Open `/dm` to return to your permanent DM. Its existing `/threads/<threadId>` URL remains valid
for links to that specific conversation.

Agents can use `surface.messages.send` with `client=native` and `sessionId=dm`. Native requests
resolve `dm` using the authenticated requesting user. Trusted agent runs from another surface, and
heartbeat runs, use the configured native owner's access after Core validates their control capability.
Restricted and unverified requests cannot use this cross-surface access. Other users' private DMs stay
inaccessible to the owner. The alias is documented in `surface.help` and native agent instructions.
For deferred delivery, call `surface.messages.list` with the same target and save the concrete
`meta.session.channelId` returned by Core. Heartbeat messages are visible assistant posts and do not
start another agent run in the destination thread. Cross-thread agent messages trigger a run only with explicit
`triggerRun: true` and the deployment setting enabled. Native is optional for heartbeat; see [heartbeat](heartbeat.md).

## Background notifications

Settings → Notifications has separate event choices and a Background push toggle. Enabling background
push registers this browser with Core, which sends encrypted Web Push when a response finishes or a
run fails. A surface post that does not start a run also sends a push under the completion preference,
unless the send uses `silent: true`. Notifications show Lilac, the thread title, and a short
assistant-response preview. Clicking
opens the thread. Viewing a visible, focused thread suppresses that user's background pushes on all
devices, even when push is disabled or unsupported on the viewing device. Focus clears when the tab
is hidden or blurred; disconnected tabs expire after 60 seconds without a presence heartbeat.

Successful responses notify the browser that submitted the turn first. If the response remains unread
60 seconds later, Core notifies the user's other eligible devices. Reading the response on any device
cancels that escalation. The read acknowledgment requires the selected conversation's latest completed
turn to be visible in a focused window; returning focus or reconnecting retries it.

If the initiating browser has no eligible push subscription, or its push request fails, Core sends to
other eligible devices immediately. Run failures and agent-initiated posts retain immediate broadcast
delivery. The initiating browser is identified by a hash of its push endpoint on the accepted input;
steering does not replace the turn's initiating device. Existing inputs without an identifier retain
broadcast behavior. Each user's subscriptions and read state remain separate in shared threads.

Delayed notifications are held only in memory. A Core restart during the 60-second delay drops the
pending escalation; startup does not replay it. Before sending, Core rechecks the same turn and history
generation, read status, access, archive state, viewing presence and current notification preferences.
Newer work cancels the earlier escalation.

Use HTTPS. On iOS/iPadOS 16.4 or newer, add Lilac to the Home Screen and enable notifications from the
installed web app. Core generates and retains signing keys automatically. No Firebase project or Apple
developer account is required. Core needs outbound HTTPS access to the browser's push service. Delivery
is best effort; failed transient sends are not queued. Explicit logout removes this browser's subscription.

## Structured question protocol

The Level 1 `question` tool defaults to deferred mode. It creates a `data-question` display part in the
request turn and returns a question-call ID. Normal replay, reconnect snapshots and turn hydration carry
that part. The agent may finish its current turn; the question remains pending until answered or
dismissed, including across Core restart. Deferred questions have no inactivity timeout.
`mode: "sync"` waits inside the tool call and retains a ten-minute timeout. Core startup interrupts
persisted sync calls whose live wait ended with the previous process.

`questions.read({ threadId, messageId })` returns the call, where `messageId` is its question-call ID.
`questions.pending({ threadId })` lists pending calls independently of the loaded history window.
`prompts` contains the complete set of questions. `view.prompt` retains the first prompt for display
compatibility. One freeform message answers the entire call; the agent interprets which answers the
message provides. The protocol does not enforce an option selection or an answer to every prompt.

Submit an ordinary native input with `questionReply: { messageId, token }`, using the first prompt's
`customToken`. Normal text and attachments are accepted, including an attachment-only reply. Input
acceptance and question resolution commit atomically; retries reuse the same command ID. Files must
finish uploading first. The reply reaches the model through normal native message delivery with the
original question context. The answered view links to the reply message. Explicit sync calls return a
`kind: "message"` answer with the reply text, message ID and attachment IDs. Replies to an active sync
call steer its existing run, even when the composer normally queues follow-ups.

`questions.dismiss` accepts thread ID, message ID, history generation and the same token. Only the
intended respondent with current thread edit access can answer or dismiss. Stale tokens, duplicate
answers under new command IDs and discarded history are rejected. The web uses its ordinary composer
for replies and attachments; numbered options populate the draft without sending. Other viewers see
read-only questions. The TUI has no question controls in this release.

## Surface tools

Native surface tools accept both `native:<threadId>` and the bare thread ID returned by listings.
Use `native:<threadId>` as the canonical session ID. `surface.sessions.list` paginates through all
readable active threads, subject to its requested limit. Set `archived: true` to list archived threads.
Message reads and lists include display names and reply context. Lilac's projected replies support
editing, deletion and reactions, including replies created before explicit author metadata was added.

`surface.messages.send` creates a separate message. `attachment.add_files` attaches a file to the
active response. Both copy files into managed blob storage and expose native resource attachments;
the original local file can then be removed. Active-response attachments participate in output replay,
checkpoint rollback and thread rewind. A canceled response retains attachments already published.

Recent agent writes include projected responses and tool-sent messages. Startup restores missing links
for historical responses whose native input records identify the owning request. It cannot infer the
owner of older standalone tool messages that have no request link.

`conversation.thread.search` and automatic recall use the same summary and embedding index for
Discord and native conversations. Both origins search all retained native threads and allowlisted
Discord conversations. Native ownership and sharing grants do not restrict these agent memory reads;
they still control native UI access and conversation modification. Deleted, rewound, pending-mutation,
and ephemeral native content is excluded. Explicit `participantId` filters remain available; automatic
participant filtering applies only within Discord when the request originates there.

Agents search and read the same content through the `context` tool, which also covers exact message
text. In restricted safety mode, `context` and automatic recall stay within the run's own
conversation.

Search supports lexical, semantic, and hybrid retrieval with shared ranking and `minScore` behavior.
Use `surface: native` or `surface: discord` to restrict a search. Compact results, metadata, reads, and
automatic recall include `surface`. Native conversation-memory IDs use `native:<threadId>` and can be
passed directly to `conversation.thread.read`. The DM is indexed per context window as
`native:<threadId>:<firstMessageId>`; its `native:<threadId>` ID reads the newest window. A thread
that covers several subjects returns one result per subject, with `offset` marking where that
subject starts in the thread. Summarization maintenance uses the shared runner and
supports native IDs, dry runs, force, clear, and embedding refresh. Structured questions use the
`question` tool and the [native question protocol](#structured-question-protocol).

## Temporary operator console

The container includes `lilac-tui`. From the installation directory, run:

```sh
docker compose exec --user root lilac lilac-tui
```

The installer offers "Talk to Lilac now" after deployment. Terminal-only installation needs a model
provider but no Discord, local password, or Clerk account. Web and Discord can be configured separately.

Each invocation creates one temporary owner conversation. Ctrl+Q exits, cancels active work, and deletes
the conversation using native deletion. If the terminal disappears, heartbeats stop and Core deletes the
conversation after 30 seconds. Reconnecting within that grace period keeps the same invocation alive.
Core cleans abandoned conversations before recovering agent work after restart. Temporary conversations
stay out of the web sidebar and search. Normal deletion and resource-retention rules apply; this is not
secure erasure of databases, logs, provider records, or backups. Files created by tools and external
side effects remain.

The console uses the existing native protocol and agent runner. Its separate HTTP/WebSocket listener
binds only to container loopback on port 8788, which is not published. Every request requires the root-only
`/run/lilac/operator-token` in an authorization header. Startup rotates that token; Core receives its
hash. The authenticated identity is the configured native owner. Tools still execute with the Core
service user's authority, never the terminal client's root identity.

There is no saved login, disk conversation cache, remote URL option, thread browser, or standalone TUI
release. The image's Bun runtime loads the root-owned console and dependencies. Local password and Clerk
web authentication continue to work independently. The legacy Clerk OAuth-client configuration is no
longer needed by the terminal.

Enter sends; Shift+Enter adds a line; Ctrl+C cancels work; Ctrl+Q exits. Ctrl+M selects a model and Ctrl+K
shows queued inputs. Use `$` or `/skill:` for skills and `/` for commands. `:help` lists the remaining
terminal commands. `:attach /path/to/file` reads a file inside the container. The console renders plain
text and strips terminal control sequences. It does not read the host clipboard.

For source development, `bun run dev:tui` connects to the same local operator endpoint. It requires
access to the operator token, just like the container command.

## Persistence and rollback

Back up `native-surface.db` together with Core's transcript, resource, request-delivery and agent-run
stores and managed blob data. Use the normal coordinated shutdown or a consistent SQLite backup;
copying only a live database file can lose accepted work.

Native input receipts and upload readiness are durable before execution admission. Native output
uses a managed nonexpiring event topic; projection receipts make replay idempotent. Agent-run
checkpoints record the output frontier they cover. Recovery keeps the output covered by that frontier
and removes abandoned output, including discarded text that arrived before retained text. Core
compacts surviving parts and replays the corrected indexes to connected clients. External tool effects
still have the existing at-least-once recovery behavior.

Reactions added or removed by users remain current on surviving messages. A replacement text edit
survives when the checkpoint covers any of the replaced text, without inheriting discarded stream
fragments or their incomplete flags.

Core coalesces adjacent streamed text into parts of at most 8,192 UTF-16 code units. The terminal and
reference previews join adjacent text parts verbatim and keep attachment boundaries.

Core decodes one input and its complete turn at a time, including during startup and cross-page
repairs. It checks that stored IDs agree before trusting a projected reply. A full rebuild still
collects link IDs for the whole history, not the decoded message bodies. Messages with more than
128 parts need no migration. Clients receive them in pages of at most 128 parts per message.

Core links new output and delivered sends immediately. Each minute, maintenance aims to finish one
pass over retained inputs and send groups. It reads up to 16 records of each kind per page, finishes
the page's reads and writes, then yields to the event loop. Each source stops at its own initial
highest ID and stays finished until the next pass. A failed page is retried. The next pass catches
late links and changes behind the cursor. Maintenance skips writes when all projected IDs already
have active Native links for that request and thread. Otherwise it reads the links again after the
insert attempt: an existing mapping can belong to another request or have been deleted. Repair does
not revive deleted links.

This favors timely recovery over reducing total work: a full pass still visits all retained records
of both kinds. After five seconds, maintenance resumes unfinished work on the next tick so other
maintenance can run. The budget is checked between pages, not during a page: a large turn, a thread
scan for unresolved IDs, or a scan of send groups during checkpoint repair can take longer. Only
cursor IDs are kept in memory; startup still rebuilds all links. Once ingress shutdown begins, new
maintenance calls return immediately and a pass yielding between pages exits before further store
access.

Core checks references outside the current turn against the live thread. A delivered send group alone
does not prove that its messages still exist. Repair rejects a delivered group if its record ID or
thread ID differs from its stored payload. Core looks up posted turns by message ID, then uses
the request index to find input turns for remaining replies, even on another page. Both checks
require a matching message in the authorized thread. Only unresolved IDs need a batched scan of
that thread. Before removing a stale link, maintenance restores links from all inputs and delivered
groups for the affected transcript, even across pages. Immediate repair does the same when the
send originated from a different request than the one that owns the transcript. This protects a
live reply's checkpoint.

See [MIGRATIONS.md](../MIGRATIONS.md) before downgrading. Older builds do not understand native refs,
resource origins or native recovery checkpoint fields. Drain work and keep a consistent backup before
switching binaries.

## Diagnostics and compatibility

Backend, shared clients and display projection use native protocol version 1. Update the server and
clients together. Older web tabs retain assets until reload; terminal clients report an incompatible
response instead of interpreting another protocol version.

Debug logging under `surface:native:metrics` records connection IDs, application-frame byte counts,
bootstrap duration, replay kind/resets, queue pressure and handoff failures. Request and thread IDs
correlate output commits with socket enqueue timing. This timing ends at the server's socket send,
not at client rendering. Byte counters exclude TLS and WebSocket framing overhead. Metric fields
omit credentials and conversation bodies.

### Send Now RPC

An authenticated client can call `runs.queue({ threadId, includeSendNow: true })` to receive
optional `canSendNow: true` on eligible entries. Eligibility reflects the queue snapshot. Core
checks ownership, edit access, attachment access, history generation, and the active run again
when it claims the entry.

Call `runs.sendQueuedNow({ threadId, inputId, runId, historyGeneration })` with the queued entry's
`inputId`, the current active `runId`, and the thread's current history generation. The request
contains identifiers only. Core takes the payload from the stored entry. `{ ok: true }` acknowledges
acceptance. A competing claim, withdrawal, natural dequeue, or stale run or generation can return
`CONFLICT`. Refresh the queue after a conflict or an uncertain response.
When an older Core rejects the opt-in query, Web retries the ordinary queue read. Send Now is
available once Core supports the RPC.

## Design system

Open `/design-system`, or use the palette button in the sidebar, to inspect the real UI components
with synthetic examples. The page requires no login and makes no requests for conversations or
configuration. It includes dark/light themes, thread states, messages, composer, attachment previews,
code blocks, controls, overlays and layout. Question cards use the ordinary composer for answers and attachments; the TUI has no question controls.
