# Upgrade and rollback reference

Read this before changing deployed binaries or stored-data formats. Configuration-file conversions are
in [Core configuration upgrades](docs/core-config-migrations.md); native setup is in
[Native surface](docs/native-surface.md). After a release that changes a stored data contract,
[run the upgrade scenario](DEVELOPMENT.md#end-to-end-agent-scenarios) from that Catalina tag.

This file covers upgrades from release `build-36f8bfddc577-46383573740-1` (2026-11-30) or later. An older
installation must run that release first; see
[Upgrades from before 2026-11-30](#upgrades-from-before-2026-11-30-breaking). Follow that release's copy of
this file, then the entries below:

```sh
git show build-36f8bfddc577-46383573740-1:MIGRATIONS.md
```

<a id="automatic-transcript-and-workflow-blob-migration"></a>

## Offline transcript and workflow blob cutover

Current Core requires managed-blob transcript schema 6 or later and workflow schema 26 or later.
The Docker entrypoint no longer migrates legacy data or creates a migration backup. The old
`LILAC_AUTO_MIGRATE_BLOB_STORAGE` opt-out and startup migration wrappers have been retired.

Legacy transcript schema 5 with workflow schema 25 must cross the offline migration at upstream
commit `f2c90667ac5616796c992602ca5fb5be726cf40d` before starting this build. Stop producers,
create and verify a coordinated database/blob/state backup, run the historical command's dry-run,
then apply and verify it offline. Mixed, corrupt, drifted or future states require diagnosis;
no deployed baseline is assumed. Other legacy combinations need their matching historical path.

See the [verified offline procedure, support boundary and rollback instructions](docs/fork-integration-20261111/migration.md).
Restore matching pre-upgrade databases and blob storage together when rolling back or recovering
from a partially applied migration. Starting an older binary alone does not undo the cutover.

## Upstream sync 189

Before switching from Catalina #190, pause ingress and let the old version drain jobs, child runs,
workflow actions and [queued steers](#native-queue-send-now). Review the
[cutover](#plan-the-cutover), [Redis durability](#redis-syncs-each-write) and [rollback](#roll-back)
steps. Include schedule storage, Native session state, heartbeat files and the request-delivery
journal in the backup. Avoid concurrent writers from different versions. After startup, verify
the owner and linked Discord accounts, active schedules, unresolved requests, pending questions,
job events and expected conversation history before resuming ingress.

Review who can edit each Native thread. The starter's authority extends to trigger cancellation
and the owner's schedule access can include Discord. Trusted conversations can schedule heartbeat
work in a shared session. Workflow actions check the platform, channel and user and may be taken
from another message in that channel. Treat shared threads and workflow controls accordingly.
Review [linked files](#native-linked-files) before sharing conversations. A readable file linked
by the assistant can be copied into thread storage and remain available after the original changes
or is removed. Review [persistent local sign-ins](#local-sign-in-sessions) on shared devices.

### Automatic subagent steer recovery

Catalina #176 used UUIDv7 and `subagent:auto-steer:<delivery UUID>` for missed automatic
steers, with separate registration and interruption rules. Upstream now uses
[`subagent-message:<delivery>`](#background-jobs-and-their-wakes) for accepted unread messages,
including forced steers. This receipt namespace does not reconcile the old keys. A handoff
mid-flight can repeat work or start a follow-up after an interruption. Do not retry by matching
text or rewrite receipts. Check pending deliveries in a consistent read-only copy before switching.

```sql
SELECT count(*) FROM request_delivery_records
WHERE state IN ('prepared', 'accepted')
  AND substr(request_delivery_id, 15, 1) = '7';
```

This count only detects pending v7 deliveries. Check other live child runs and pending work
separately. If any remain, finish recovery on the originating build before cutting over.
Restore the complete pre-upgrade snapshot to roll back.

## Upstream sync 176

- Review heartbeat prompts. Heartbeats can use `ssh.hosts` and `ssh.probe` on configured hosts.
  The probe runs a fixed diagnostic script and may upload and start `lilac-remote` on a supported
  host. Heartbeats have no general-purpose SSH command or upload callable.
- Heartbeats and their subagents can list the configured Native owner's threads and runs
  without a verified surface user. Review [heartbeat permissions](docs/heartbeat.md).
- File matching follows the runner's leading-dot rules. A negated class such as `[!.]*` can match
  `.env`, including inside a brace group. Use explicit deny paths for files that must stay private.
- Let jobs finish before switching versions. Check the result on the host before retrying a write
  after a lost connection. Review the [runner requirements and rollback steps](#commands-and-files-through-one-runner-session)
  for local and SSH operations. The shell fallback is gone.
- Concurrent Redis subscription stop and bus close can scan ephemeral delivery state more than
  once. The upstream regression checks that the consumer group is destroyed once.
- A provider retry can omit rejected media or the oldest attachments when a request is too large.
  Original attachments remain in the conversation. Check which inputs the model saw before relying
  on an answer about an attachment.
- Deploy Core and Web together. Allow active runs and queued inputs to settle before switching
  versions. Native checks durable delivery state on admission and repairs transcript links on
  startup and during delivery. Web uses upstream cache ordering and history pagination.
- Update custom instructions for the [retired search tools](#retired-search-tools-and-tools-loaded-on-demand).
  The client compatibility fixtures share identical schemas through aliases. They still represent
  the previous Catalina release and require no client data conversion.

## Plan the cutover

1. Identify the installed build, config version, and database schema versions. Configuration,
   native protocol, and SQLite schema versions are independent.
2. Drain work when repeated external effects would be harmful, then stop Core and other producers.
   Recovery is at least once; a backup cannot undo a tool's external effects.
3. Back up Core databases, managed blob storage, and required Redis state as one consistent set.
   Use a coordinated shutdown or consistent SQLite backup; copying a live database without its WAL
   can lose accepted work. Preserve configuration and credential files privately.
4. If the installation is older than release `build-36f8bfddc577-46383573740-1`, start that release once
   with the data before you start current Core. If transcript storage also predates schema 6 or workflow
   storage predates schema 26, run the [offline blob migration](#core-unified-blob-storage-clean-break)
   before that. Later schema migrations run at startup.
5. Apply configuration and caller conversions. Upgrade Core, tools, web, TUI, shared clients, and the
   optional computer gateway together, even when the protocol number is unchanged, because their strict
   codecs reject unknown fields. Reload old browser tabs.
6. Verify startup health, a new request, retained history, resource reads, and configured integrations.
   Verify native deployment settings and subagent authority after adopting v3.

## Roll back

Restore the matching pre-upgrade databases, managed blob storage, and Redis state together, with
producers stopped. There is no automatic downgrade. Never remove migration markers to force an older
binary to open current data. Drain active runs, workflows, and jobs first: older strict decoders can
reject newer checkpoints, events, and records even when the schema version matches.

| Store                                      | Current version                | Older builds                                                              |
| ------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------- |
| Workflow database                          | 30                             | Reject it                                                                 |
| `agent-transcripts.db`                     | 15                             | Reject it, unless they support schema 15                                  |
| `native-surface.db`                        | 8                              | Reject it                                                                 |
| Agent-run journal in `request-delivery.db` | 2                              | Recreate the journal and restart active runs from their accepted messages |
| Computer-use gateway SQLite                | 1                              | Have no gateway store                                                     |
| Conversation-memory index                  | `conversation_index_v3` marker | Need the derived index rebuilt                                            |

Recovery is at least once. A restart can repeat model calls, tool calls, external effects, or terminal
output.

## Changes

### Interrupted work and request mode

Core creates `conversation_disruptions` in `request-delivery.db` at startup. The table stores unread
facts by conversation and event key. After a model step consumes them, only the keys and read times
remain until retention cleanup. Older versions ignore the table. No offline migration is required.

Accepted work can include `safetyMode`. Core saves the resolved mode before running the model or
tools. On recovery, older non-native requests without a mode default to restricted. Native requests
can use validated conversation authority. Missing or invalid identity still restricts the request.
Restricted primary Bash runs discard workspace mutations. The shared conversation policy is unchanged.

A stored workflow completion target for a subagent can include its selected `model`. Older targets
use the existing model selection rules. Older readers can reject either new field. Drain accepted
work and active delegations before downgrading, or restore the coordinated pre-upgrade backup.

### Progress of interrupted turns

Run checkpoints can now store `lastProgressAt`, the time of the last confirmed progress in milliseconds
since the Unix epoch. Core uses the checkpoint write time for older checkpoints, and the original input
time when no checkpoint exists. A restart or a retry does not renew the 24-hour limit for interrupted
interactive work. Older builds reject checkpoints with the new field and can repeat the accepted request.
Let active runs finish before a rollback.

### Scheduled wake recovery

The optional `retry` field in `schedules.pending_run_json` tracks the original attempt time, attempt count
and next retry time. A null retry time means that the last attempt started. Existing rows keep their
wake ID and due time. When a sent wake has no recorded attempt time, Core uses its due time to bound
uncertain retries. Native input records and the bus request's `raw` object can include `scheduledWake`
with the original schedule ID, due time, prompt time, deadline and interval where known. An older queued
input cannot recover a deadline it never stored. Discovery uses the heartbeat session and idle policy.
No SQL migration is required. Restore the pre-upgrade backup for rollback because older strict readers
reject the new schedule and native fields.

### Discord relay attribution

Core adds a nullable `post_hash` column to `discord_relay_messages` in `discord-surface.db`.
For new relays it stores a fingerprint of the outgoing text and reply target. When Discord omits the
nonce and Core lost the send response, a unique match can restore the author in history. Older rows
still need a message ID or nonce. Older versions ignore the extra column on rollback.

### Subagent depth

All configuration versions accept `agent.subagents.maxDepth` above 2. The default stays at 2.
Before rolling back, lower a higher setting to 2 and drain active delegations. Older builds reject
stored workflow completion targets with a depth above 64. If a run reached that depth, restore
the pre-upgrade backup for rollback.

### Native linked files

Native text events can now include `linkedUploadIds`, and the native turn projection can store
`linkedUploads` on each message and `completedRun` for ordered replay. Staged uploads can store
`pendingOutput` with the destination turn ID and run number. Existing events and turns remain
readable. Update Core producers and consumers together. Older strict decoders reject these fields,
so restore the pre-upgrade backup for rollback. Previously published local links still require
the original files.

### Upgrades from before 2026-11-30 (breaking)

Core no longer contains the upgrades that release `build-36f8bfddc577-46383573740-1` and later releases have
already run. Data that this release or a later one has opened needs no action. For older data:

1. Back up as in [Plan the cutover](#plan-the-cutover), then follow that release's `MIGRATIONS.md`.
2. Start that release once with the existing data and Redis instance. Wait until Core is healthy.
3. If Core logs that workflow consumer-group retirement failed because an older group exists, stop every
   older Core before retrying with `LILAC_CONFIRM_SINGLE_VERSION_WORKFLOW_WAIT_RESOLVER=1`. Current Core
   ignores this variable.
4. Stop the bridge release, then start current Core.

For Compose, work in the existing deployment directory. Keep its project name, environment file and
override files, so `./data` and the project's Redis volume still point to the installation you backed up.
Keep Redis running. Save this temporary override as `bridge.yaml`:

```yaml
services:
  lilac:
    image: ghcr.io/stanley2058/lilac-mono:build-36f8bfddc577-46383573740-1
```

These commands assume the default project name and a single deployment file. Include your usual
`-p`, `--env-file` and extra `-f` options if applicable, with `-f bridge.yaml` last. Before starting Core,
check the resolved image, data mount and Redis connection locally with `docker compose config` using
the same options. Its output can include credentials.

```sh
docker compose -f compose.yaml -f bridge.yaml pull lilac
docker compose -f compose.yaml -f bridge.yaml run --rm --no-deps --service-ports lilac
```

Only for the retry in step 3, insert `-e LILAC_CONFIRM_SINGLE_VERSION_WORKFLOW_WAIT_RESOLVER=1` before
the final `lilac` in the run command. Omit the bridge override when starting current Core.

| Store                                      | Oldest supported version                                                                           | If the data is older                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `agent-transcripts.db`                     | Schema 15                                                                                          | Core does not start                           |
| Workflow database                          | Schema 26                                                                                          | Core does not start                           |
| `native-surface.db`                        | Every version                                                                                      | Core upgrades it at startup, as before        |
| Agent-run journal in `request-delivery.db` | Schema 2                                                                                           | Core does not start                           |
| Questions in `request-delivery.db`         | `platform` accepts `native`, and `mode` exists                                                     | Core does not start                           |
| `background-jobs.db`                       | `platform` accepts `github` and `unknown`                                                          | Core does not start                           |
| `discord-search.db`                        | `attachments_hash`, and the attachment cache columns `blob_ref_version` to `blob_cached_at`, exist | Core does not start                           |
| Conversation-memory index                  | `conversation_index_v3` marker with `discord_rebuild_pending`                                      | Core rebuilds it, as before                   |
| Redis `evt.adapter` stream                 | No `workflow-waits` consumer group                                                                 | Core does not trim the stream past that group |

When Core refuses a file, it keeps the data in it. The message names the file and that release. For a workflow
database below schema 26, it names the offline blob migration instead. Do not delete the file to get past the
message.

Core still recognizes `subagent_result` in stored run checkpoints. It skips results the model already saw
and closes an unfinished tool call before delivering a late completion as a generated message.

Core no longer deletes the message cache tables it used in `discord-surface.db` until February 2026.

### Redis syncs each write

Core now relies on Redis to sync each write to the disk before it answers. The Compose files in this repository
and those of the installer run Redis with `--appendfsync always`, but an upgrade does not change the Redis service
of an existing installation. There, a power cut still loses the messages and answers of about the last second, and
nobody hears of it. Change the command of the `redis` service, then run `docker compose up -d redis`:

```yaml
command: ["redis-server", "--appendonly", "yes", "--appendfsync", "always"]
```

Core works without this change, and a rollback can keep it. The volume and its data stay as they are.

### Cards of workflow runs and questions

Workflow database version 30 adds a trigger that marks the card of a run as due whenever the run changes. The
upgrade also marks the cards that an older Core may have left behind the end of their run, and Core redraws them
at its first start.

Questions in `request-delivery.db` get the column `card_due`. Older builds can open the file and ignore the
column. Core does not repair the cards of questions that ended before the upgrade.

### Shorter transcript retention

`agent.transcriptRetention.maxAge` now defaults to `30d` instead of `180d`, and it also applies to native
threads. Core deletes the transcripts of a native thread when its newest one reaches that age. In a DM, which
rarely goes idle, Core deletes the transcript of each turn when it reaches that age. The thread keeps its
messages, and a later run sees the messages of a deleted turn without its tool calls. Core deletes the old
transcripts at its first start, and those of an active DM about a minute later. This cannot be undone. To keep
transcripts longer, set `maxAge` before the upgrade. A version 1 configuration has no such setting, so convert it
to version 2 or 3 first. After a rollback, an older Core refuses the next message in a native thread whose
transcripts are deleted.

At its first start, Core also rewrites `agent-transcripts.db` once with `VACUUM`, so that it can return free
space to the disk in small steps. This needs free disk space of up to twice the size of the file. If it fails,
Core logs a warning, continues, and tries again at the next start. Core also adds indexes to this file, so that
it can delete many transcripts quickly. The schema version does not change, so older builds with the same version
can open the file.

### SQLite write-ahead log

At its first start, Core switches the native, transcript, workflow, Discord, conversation, and discovery
databases to write-ahead logging, as `request-delivery.db` and `background-jobs.db` already use. Schema
versions do not change, and older builds can open the files. Next to each open database there is now a
`-wal` and a `-shm` file. A backup script that copies only the `.db` file of a running Core misses recent
commits, so stop Core first or use SQLite's own backup.

### Interrupted tool calls

A stored run checkpoint can now end in a tool call without a result, so that a restarted Core can tell the
model that the call had started. An older build sends such a call to the provider as it is, and the provider
refuses it. Before a rollback, let active runs finish.

### Delivery keys in tool calls

`orchestrate` no longer takes `commandId`, and `workflow.run.trigger` and `workflow.trigger.create` no longer
take `idempotencyKey`. Calls that still send them fail, so remove `--idempotency-key` and the JSON field from
saved scripts. Core now treats only an identical trigger from the same tool call as a repeat. A script that
relied on a fixed key starts another run or schedule each time, so check `workflow.run.list` or
`workflow.trigger.list` before you run it again.

Core no longer uses the `discord_relay_results` table in the Discord database. It leaves an existing table in
place, and an older build creates a missing one.

### Finished answers

A stored run checkpoint can now have `finishedReply`, the text of a complete reply and the index of its
first message. A restarted Core sends that reply as it is. It asks the model again only for what came after
the reply, such as a queued message or a job that has ended. Checkpoints without the field resume as before.
An older build rejects a checkpoint that has it and restarts the run from its accepted message. Before a
rollback, let active runs finish.

### Published text

A stored run checkpoint can now have `publishedText`, the reply text of the run at that point.
A restarted Core sets the reply back to that text before it continues. Checkpoints without the field
resume as before. An older build rejects a checkpoint that has it and restarts the run from its accepted
message. Before a rollback, let active runs finish.

### Start of the response

A stored run checkpoint can now have `response`: the index of the first message that the run itself has added,
and how often the run has compacted its history. A restarted Core uses it to store the work from before the
restart together with the answer. For a checkpoint without the field it stores as much as before. An older
build rejects a checkpoint that has it and restarts the run from its accepted message. Before a rollback, let
active runs finish.

### Discord delivery IDs

The delivery ID of a Discord message now comes from the message, and was random before. An event that Core
handled but did not acknowledge before an upgrade or a rollback can start a second request for its message.

### Background jobs and their wakes

The request that tells a Discord session about a finished job now has the ID `discord:<channel>:wake:<wake>`, and its
cancel button is `lilac_cancel:v2:<channel>:w:<wake>`. After a rollback, an older Core cannot read this ID, so the
button of such an answer does nothing. The formats of all other requests and buttons are unchanged.

Core adds `wake_accepted` to `background_jobs` in `background-jobs.db` so a restart does not send a job's
wake again after its delivery receipt expires. Existing pending jobs without a recorded acceptance retry
with their stored wake ID. Older builds ignore the column. After a rollback, they can send an unread
event again once its receipt expires.

`delivery` can be `suppressed` while a job still runs because its session was stopped or deleted.
`wake_id` names the last wake that claimed the job. Core ignores old `consecutive_wakes` counts from 0 to 10.
It still reads and writes 11 to hold wakes after Stop until the next user message. A rollback
restores the old limit of ten wakes.

A message that a subagent accepted but ended without reading gets a run of its own, with the receipt key
`subagent-message:<delivery>` in the workflow database. If no such run can start, Core stores a failed one, so that the
sender hears of it. Before a rollback, let active jobs and subagents finish.

### Results of questions in the history

The stored message with the result of a question now has the marker kind `question_result`. After a rollback, an older
Core reads it as a message of a user, and shows the model the same text.

### Messages of a Discord request

`request-delivery.db` has a new table, `request_delivery_input_messages`. It records which Discord messages each
request answers, and which ones a user withdrew before they had a request. Core creates it at startup and deletes
its rows with the request, or after seven days for a withdrawn message. Requests from before the upgrade have no
rows. An older build ignores the table.

### Text that looks like a data URL

Core now accepts a `cmd.request` message in which a text starts with `data:` and has a comma. It refuses
inline data only in the `raw` field. An older Core refuses such a message, so after a rollback a thread with
such a text in its history gets no answer. If a native message of that thread still waits, the older Core
does not start. Before a rollback, let waiting messages and active runs finish.

### Larger native requests

A native RPC request can now have up to 16 MiB instead of 2 MiB, so that the web app can save each text file
that it can edit. An older Core refuses a larger request, also from a newer web client.

### Drafts in the browser

The browser now keeps drafts whose model or command ID has characters such as `/`, `.`, or `:`, for example
`openai/gpt-5.1` or `custom:review`, or up to 512 characters. It also keeps up to 512 drafts of each user,
and no longer 24. After a rollback, the older web bundle shows a draft with such an ID as empty, and replaces
it when the user writes another one there. It also trims the drafts that it can read to the newest 24.

### Unconfirmed messages in the browser

The browser now stores each message until Core confirms it, in the same store as the drafts, so that a reload
does not lose it. The database version does not change. An older web bundle, in an open tab or after a rollback,
does not show these messages, leaves them in the browser, and deletes them at a sign-out. A browser without
IndexedDB or Web Locks keeps these messages in memory only, so a reload loses them there.

### Cached threads in the browser

Projection 5 gives versioned thread rows their own keys. An older Catalina tab can replace a
projection 4 checkpoint without overwriting newer offline turns. Open each conversation online
once to refill its cache after upgrading. Drafts and pending withdrawals keep their account keys.
Messages and drafts stay. After a rollback, or in an open tab with the older web bundle, a sign-out deletes only
the threads that the older bundle stored. The newer copies stay in the browser until a sign-out with the newer
bundle.

### Workflow agents across an upgrade

A workflow now sends the prompt of an agent under the same delivery ID when Core sends it again, and its cancel
names the attempt that it stops. The database schema does not change. If an older Core sent an agent's prompt just
before the upgrade, the agent can get it once more. A cancel that the older Core sent and that is still on its way
can also stop an agent that was resumed since. Both are possible after a rollback too. To avoid them, let active
workflow agents finish before an upgrade or a rollback.

A resumed workflow now starts each agent that the pause stopped with a new request. Its prompt has a second
message with the marker kind `restart_notice`. After a rollback, an older Core reads that message as one of a user.

### Replies that a workflow waits for

The workflow database now records for each incoming message whether a workflow wait took it or the router got
it, and keeps that record for 7 days in `workflow_adapter_event_suppressions`. This needs no new schema version.
Empty run and operation IDs mean that the router got the message. An older Core reads each record as "a
workflow took it", so after a rollback it ignores such a message if the bus delivers it again. To avoid that,
restore the databases from before the upgrade.

### Which run posted a message

`surface_message_to_request` in `agent-transcripts.db` has a new column, `output_start`. It tells which run of a
request posted a message, so that a reply event that arrives late cannot replace the answer of a later run. Core
adds the column at startup. The schema version stays 15, so older builds that support schema 15 can still open the
file. Links that an older build writes have no value there, so Core treats their messages as those of the first
run, as before.

### When the prompt of a run was put together

`request_transcripts` in `agent-transcripts.db` has a new column, `prompt_composed_ts`: the time in milliseconds at
which the prompt of the run was put together. When a run has summarized the conversation, the time tells which answers
the summary cannot have, so they stay in later prompts. Core adds the column at startup. The schema version stays 15,
and older builds that support schema 15 ignore the column. Rows that an older build writes have no value there, so
Core takes the answers above such a summary as part of it, as before.

### Which messages a summary covers

`request_transcripts` in `agent-transcripts.db` has a new nullable column, `prompt_message_ids_json`: a JSON array with
the IDs of the Discord messages that the prompt of the run covered. Only a run that has summarized the conversation has
a value there, with at most the newest 1,000 IDs. The router sends the IDs in the new optional field `promptMessageIds`
in the `raw` of a request, also for the wake of a job. Core adds the column at startup. The schema version stays 15, and
older builds that support schema 15 ignore the column and the field.

A later prompt leaves out only what is certain to be behind the summary: the messages in this list, those that the row
still has word for word, and those that joined the run. A summary of an older version has no list. Until the conversation
is summarized again, each prompt then repeats the messages before that summary which are still in its part of the chat.

### Tool server, login and review hardening

- The tool server's TCP port (`LL_TOOL_SERVER_PORT`, default 8080) now listens on `127.0.0.1` only.
  Clients on another machine or container must run beside Core or use an SSH tunnel.
- `POST /reload` requires the `x-lilac-operator-token` header. `tools onboarding.reload_tools` is unchanged.
- `/health`, `/healthz` and `/readyz` return only `ok`, `live` and `ready`, with the same status codes.
  Send the operator token to get the previous full response.
- Local login counts failures per client address. Behind a reverse proxy, the proxy must append the
  client address to `X-Forwarded-For`; see [Native surface](docs/native-surface.md).
- GitHub review requests run only when the requester has write access to the repository. A push restarts
  a running review only when the pusher has write access. Core ignores review requests while it cannot
  look up its own GitHub login.
- Restricted requests can fetch only public web addresses, with `fetch` or `read`, and cannot use
  browser mode. Core checks only the starting URL before it hands a page to an extraction provider, so a
  self-hosted Firecrawl must block private addresses itself. A configured
  default mode of `browser` becomes `auto` for them. Trusted requests are unchanged.

### Tool server inputs and outputs

- These inputs now accept only `true` or `false`: `silent` of `surface.messages.send`, `includeRaw` of
  `surface.messages.list` and `surface.messages.read`, `includeAttachments` of `surface.messages.list`,
  `includeSource` of `workflow.definition.get` and `workflow.run.get`, and `includeResultArtifact` of
  `workflow.run.get`. Core used to convert any other value, so that the text `"false"` meant true. Change
  scripts that send `1`, `"yes"`, or `"true"` in JSON, or use flags such as `--silent=1`. Bare flags,
  `--silent=true`, and `--silent=false` work as before.
- `onboarding.git_identity` with `mode=test` no longer returns `repoDir`, because it now deletes the test
  repository after the commit.

### Installed web themes

Core now serves web color themes and styles from `packages/surface-native/builtin-themes/` and
`DATA_DIR/themes/` through the new `appearance.themes` procedure, so deploy Core and web together.
A newer web client on an older Core shows only the bundled Lilac theme. Saved theme selections keep
their ids (`catppuccin`, `github`, `kumo`, `geist`); an id Core does not serve renders as Lilac. The
browser caches the selected themes under `lilac-theme-cache-v1`. No stored data needs migrating.

### Lilac sessions for Clerk sign-in

With Clerk authentication, Core now issues a 90-day session cookie through the new
`POST /api/auth/session` route and adds `GET /api/auth/devices`,
`DELETE /api/auth/devices/<id>` and `POST /api/auth/logout-all`. Deploy Core and web together and reload
open tabs. A device with a live Clerk session moves to a Lilac session by itself; others sign in once more.
Local password sessions do not change.

Upstream adds `native_web_sessions` at schema 8. Catalina already used schema 8 for Discord mirror
reservations in `native_discord_threads`. Startup creates either missing table even when the database
is already at version 8. No manual schema edit or backfill is necessary. Existing mappings and
reservations are retained. A null Discord thread ID still blocks a duplicate create across restarts;
see [mirror recovery](docs/native-discord-mirror.md#thread-routing-recovery) before changing a reservation.
Restore the coordinated pre-upgrade backup to roll back. Losing web sessions requires signing in again.

### Voice input

Core adds the `voice.status` and `voice.cleanup` procedures and the authenticated
`POST /api/voice/transcriptions` route. Upgrade or roll back Core and its web bundle together.
See [configuration upgrades](docs/core-config-migrations.md#native-voice-configuration).

The retired browser dictation endpoint, model, options and per-URL tokens are ignored. This upgrade
leaves those site-storage entries in place. Version-1 keybindings ignore the retired hold-to-dictate
field. Any other unknown field or invalid active binding makes the decoder use defaults. The next
shortcut edit saves the active bindings. Configure Core speech-to-text separately to enable text modes.

The browser stores the Core recording mode in site local storage under `lilac-voice-mode-v1`.
Until there is a new selection, an existing `lilac-voice-keep-audio-v1` value of `true` maps to
**Text and audio** when transcription is available. The default is **Text only** with transcription,
or **Audio only** where attachments are available and transcription is off. The old key is left
in place for builds that read it. Keep browser site data to preserve choices across rollback.

Voice input adds no Native SQLite or replay-cache schema version and requires no backfill. Saved
recordings use the existing Native upload and resource store, so they follow the same backup,
retention, and access rules as ordinary attachments. A model without audio input receives an
attachment marker and `resource.materialize` guidance on the new build. Models on older builds
use their earlier media capability handling. [Native voice and recording](docs/native-surface.md#core-voice-input)

### Context tool and orchestrate actions

The Level 1 `context` tool takes over the `list`, `search`, and `read` actions of `orchestrate`, which
keeps `send`, `interrupt`, and `create`. Both tools name targets with `ref` (`native:<threadId>`,
`discord:<channelId>`, `wfrun:…`) in place of `id` and `client`. The change is one step: there are no
aliases for the old arguments, and stored transcripts keep the old calls as history.

- A custom subagent profile whose `level1.tools` lists `orchestrate` but not `context` loses those
  reads. Add `context` to `level1.tools`, and `builtin-context` to `level1.plugins` if that list is
  explicit.
- The v3 `restricted` profile, and custom profiles that omit the matching `level1` fields, gain
  `context`. A custom profile that sets both lists and may delegate needs `context` before it can
  delegate to `restricted`, because a caller cannot grant a tool it lacks. Frozen v1 and v2 defaults
  do not change.
- Runs in restricted safety mode gain `context` for their own conversation only. Automatic recall in
  those runs no longer brings in other conversations.
- Automatic recall uses refs when the run has `context` and every entry has a supported ref.
  Batches containing Telegram use `conversation.thread.read` with each original thread ID and
  optional offset. Telegram chat permissions are checked again on read.
- Use `discord:<channelId>#<messageId>` to open a posted message. Discord transcript expansion
  and cross-surface thread control remain unavailable. A relay record grants no Native access.
- A customized `TOOLS.md` in the data directory is not rewritten. Update any text that tells agents to
  read or search with `orchestrate`.
- The telemetry proxy Worker drops the `context` tool name and its argument keys until it is
  redeployed.

### Retired search tools and tools loaded on demand

The Level 1 `glob` and `fuzzy_search` tools are gone. Agents list files with `rg --files` or `fd` in
Bash. `orchestrate`, `read_video`, and `model_catalog` stay available, but agents load them through
`find_tools`, which lists them. With the `claude-code` provider, Claude Code's own `ToolSearch` finds and
loads them instead.

- `tools.fsBackend` is still accepted and has no effect. `grep` always uses ripgrep.
- A custom subagent profile that lists `glob` or `fuzzy_search` still loads and ignores those names. If
  the profile has no Bash, it can no longer list files by name.
- Existing conversations start with the three deferred tools unloaded, even if they called one before.
  A tool loaded with `find_tools` stays loaded in later turns of that conversation.
- An OpenAI `allowedTools` option with `mode: required` that names only deferred tools can't be satisfied
  on the first request. Remove such options before upgrading.
- The SSH remote runner no longer accepts the `glob`, `walk`, and `fuzzy_candidates` operations. Core
  deploys the matching runner.
- `$DATA_DIR/.cache/fff` is no longer used and can be deleted.
- A customized `TOOLS.md` in the data directory is not rewritten. Update any text that names the
  retired tools.
- Stored loaded-tool lists can contain IDs with the new source `builtin`. Older builds ignore them.

### Commands and files through one runner session

Core runs Bash, jobs, and file tools through the `lilac-remote` runner, also on its own host. The Docker
image includes it. A checkout needs `bun run build:remote-runner` before Core can run commands or read files.

- A background job can end with the new stored stop reason `connection_lost`. The jobs database schema is
  unchanged, and old rows stay readable. An older build rejects rows with the new value, so restore the jobs
  database from before the upgrade [to roll back](#roll-back).
- A job on an SSH host stores no process ID.
- The bash tool can return the new error code `connection_lost`.
- Commands on an SSH host get the host's own environment, the non-secret `LILAC_*` values, and the requested
  secret files that the command names.
- SSH hosts other than Linux and macOS on x86_64 or aarch64 can no longer run commands. They had a shell
  fallback before.
- The per-call `rpc` protocol is gone. Core uploads the new runner on first use. When it first connects to
  a host, it deletes the runner versions in `${XDG_CACHE_HOME:-~/.cache}/lilac/remote-runner` that no session
  started from for 30 days.

### Secret requests in web

Agents on the native surface can load `request_secret`, which asks for passwords, keys, tokens, or a
whole login. The values stay out of the conversation, but anyone who can read the thread sees what was
asked for. Core writes each value to its own file in `$DATA_DIR/requested-secrets/`. A file expires after
2 hours unused, or 24 hours after creation, and Core deletes it on its next cleanup. Files stay on disk
while Core is stopped. Anything that copies the data directory can include these files.

- The native protocol gains the `secrets.answer` call and the `data-secret-request` message part. Deploy
  Core, web, and TUI together, and reload web tabs that were open during the upgrade.
- The database schema version is unchanged, but older builds reject turns that hold the new part. Restore
  a pre-upgrade native database to roll back.

### Discord threads inherit the channel allowlist

A channel in `surface.discord.allowedChannelIds` now also admits its threads and forum posts for
messages, slash commands, and tools, as conversation memory already did. Those used to need the thread
itself or its server allowlisted. After the upgrade Lilac can respond and read in every such thread it
can see, private ones included; the router settings still decide when it responds. There is no setting to
exclude a single thread; limit what the bot can see with Discord permissions. Servers in
`allowedGuildIds` behave as before.

Buttons, question forms, and `/model` autocomplete now check the allowlist too. Old buttons in a channel
you have since removed from it answer "Not allowed in this channel."

### Image generation script interface

`generate.image` now accepts only `{ code: string }`, with JavaScript executed by Bun in the calling
CLI's cwd and Core's inherited container environment. Replace calls using `prompt`, `model`, `size`,
`aspectRatio`, `inputImages`, `maskImage`, or `outputDir` with scripts. The injected global `providers`
maps configured `openai`, `openrouter`, and `xai` connections (plus the fork's `openaiCompatible` endpoint when configured) to `{ baseURL, apiKey? }`. Tool discovery
advertises configured provider names; model choices and request examples live in the built-in
`image-generation` skill.

Successful execution collection returns `{ stdout, stderr, exitCode, truncated }` inside the existing
Level 2 Result envelope, including when a script exits nonzero. Callers must check `exitCode`. Scripts
own image decoding and file writes and should print saved paths. The former image path, MIME, model,
and warning result fields are removed. Each stream is capped at 40 Ki characters and configured image
provider keys are redacted. Scripts have a 10-minute limit and receive caller cancellation through
process termination. A failed or interrupted script is not automatically retried.

The callable now has native container execution authority and is removed from restricted-session
allowances. Trusted callers with permission to call it can execute arbitrary code and access the
container environment. There is no additional sandbox. `generate.video` keeps its existing contract.
No stored data or configuration version changes are needed. Rollback requires restoring old callers
alongside the old tool implementation.

## Downstream Core Config Extensions

Manual v1-to-v2 upgrades follow [`docs/core-config-migrations.md`](docs/core-config-migrations.md). The
DF-wu fork adds these downstream-only v2/v3 contracts:

- `surface.discord.outputPreviewPlainFinalStats` was removed. Discord preview plus plain final output
  appends the stats footer whenever stats metadata is produced.
- `surface.telegram` is disabled by default and requires `configVersion: 2` or `3` to enable or configure. Frozen
  v1 configs receive the disabled universal fallback. Existing v2 configs using `tokenEnv` are rejected;
  copy the secret to `token` in `core-config.yaml`. `allowedChatIds` fails closed, `streamEditIntervalMs`
  defaults to `1500`, and `parseMode` defaults to `html`. See
  [`docs/telegram-surface.md`](docs/telegram-surface.md).
- `tools.generate` was removed together with the structured `generate.image` tool; the fork now uses
  upstream's script runner. A leftover `tools.generate` block parses with an `unknown core-config key
  ignored` warning and no effect. Scripts reach an OpenAI-compatible endpoint as
  `providers.openaiCompatible` when `OPENAI_COMPATIBLE_BASE_URL` is set. See
  [`docs/generate-image-openai-compatible.md`](docs/generate-image-openai-compatible.md).
- `surface.telegram.inboundMedia` delivers inbound Telegram photos and documents to the model. It is
  enabled by default with `maxBytesPerAttachment: 5MiB` and `maxBytesPerRequest: 10MiB`; set
  `inboundMedia.enabled: false` to restore caption-only routing.

## Native deployment upgrade

Native uses protocol version 1 with strict display and RPC codecs. Deploy Core and clients together
even when the protocol number stays unchanged. Browser projection caches are disposable and scoped
by installation and principal; canonical conversation history remains on the server. Reload external
conversation views after upgrading. Old standalone terminal binaries and their credential/cache files
are no longer used; run the container-local operator console and remove obsolete local files if unwanted.

Native terminal events, saved turns, and live turn-state changes may include a reply's token usage.
Existing turns remain readable without backfill. Older Core versions reject turns and unprocessed
events that include the added field. Update Core and native clients together. Replay cache projection
4 introduced the optional usage object. [Projection 5](#cached-threads-in-the-browser) keeps it. The client fetches a fresh replay
window after upgrade. Drafts and other account-scoped preferences keep their existing keys. Web stores
the display preference under `lilac-show-token-usage-v1` for the current installation and account in
this browser. Missing, invalid, or unavailable storage defaults to showing usage.

### Native output segments

Stored native turns can record an optional `segments` list on their private output provenance. Existing
turns decode unchanged. Older strict decoders reject the field, so restore a pre-upgrade native database
to roll back.

### Native queue Send Now

Deploy Core and the Web bundle together and reload open tabs. Send Now uses Native protocol
version 1. A converted follow-up carries optional `sentFromQueue: true` in its existing Native input
record so an unread steer can return to its position even after target expiry. No backfill is needed.
Legacy in-flight steers lack this marker. Drain them before upgrade. Older strict readers reject
records containing the marker even after settlement, so restore the pre-upgrade snapshot to roll back.
Existing queue callers can continue sending `runs.queue({ threadId })` and receive the same
response shape. Updated Web requests `includeSendNow: true` and uses `runs.sendQueuedNow`.
Core builds that predate Send Now reject the new queue parameter under the strict request codec.
Web falls back to the ordinary queue read on that validation error, with Send Now unavailable.
[Native queue RPCs](docs/native-surface.md#send-now-rpc)

Before downgrading to a Core build without Send Now, pause Native input and let the current Core
settle active runs and reconcile queued steers. Stop Core and verify that a consistent copy of
`native-surface.db` has zero unfinished steers. Use a read-only SQLite connection and check
the count:

```sql
SELECT COUNT(*) FROM native_records
WHERE kind = 'input'
  AND json_extract(data_json, '$.value.mode') = 'steer'
  AND json_extract(data_json, '$.value.completedAt') IS NULL
  AND json_extract(data_json, '$.value.state') IN ('uploading', 'queued', 'admitted');
```

If the count is nonzero, restart the Send Now-capable Core and reconcile these inputs before
downgrading. Older Core can mark an unconsumed Send Now claim as target-ended and remove it
from the actionable queue.

### Native schema 4: deferred surface sends

A default native send returns a queued acknowledgment without a visible message reference. Groups
retain first-send order per destination and become visible after the sender settles and the destination
has no active or pending input. Pending attachments retain their bytes. Startup reconciles groups;
retries do not duplicate delivered messages. Deleting the destination removes its groups, while a
history-generation change or lost write access discards them at delivery checks. There is no expiry
or operation-status API. Avoid resending an accepted message while it waits for delivery.

### Native output recovery frontier

Native runs add an optional `nativeOutput` field to version-1 agent-run WAL checkpoints. It stores
`ordinal`, the last native output publication covered by that checkpoint, and `position`, the display
ordering boundary. Existing checkpoints without this field remain valid. Non-native runs omit it.
The checkpoint writer waits for the captured durable publication barrier before writing the field with
canonical history. A failed publication retains the earlier checkpoint or accepted input.

Drain native runs before downgrading to a build without this contract. Older strict WAL readers may
reject native checkpoints containing the new field and restart from accepted input. At-least-once
model/tool execution remains unchanged; the frontier does not make external effects exactly once.

Active-response attachments share the output publication frontier. Drain native work before rollback;
older builds reject newer output event variants. Keep native state, transcripts, blobs, accepted requests,
and retained output events together. Historical standalone messages without a known request remain
unlinked; startup only restores links it can prove from retained native inputs.

### Native queued withdrawal recovery

The browser draft store keeps one pending withdrawal request per installation, signed-in account,
and conversation. Its rows have a separate key and scope so older clients still read ordinary
drafts. The IndexedDB version stays at 1. Finish any interrupted withdrawal in the updated client
before rolling back, or reopen that conversation after upgrading again to retry. Core keeps using
the existing withdrawal command and receipt. Draft rows accept the same skill and command
identifiers as Native input. Older Web builds may skip a draft containing an identifier outside
their narrower character and length limits.
When attachment links would exceed the editor or send limit, the draft stores those files with
an optional `separate: true` field on each attachment reference. Older Web builds may skip those
drafts. Save or send them from the updated Web client before rolling back.
Withdrawn drafts may also store `withdrawnInput` with the original message text and structured
command arguments. Editing the text or choosing a different command clears this optional field.
Older Web builds may skip drafts with this field.

### Native turn transcripts

A native primary run now saves only its own turn: its input message, any steering, generated context,
and the response. Earlier rows held the run's whole context, so a thread's storage grew with the square
of its turn count. Core rebuilds a native thread's context by joining the rows of its canonical turns,
which native retention already keeps. A compaction checkpoint, and a run that compacted before failing,
still save the full compacted context, and the rebuild starts there. This change predates transcript schema 15.

Existing rows need no migration. A row that does not start with its own turn's input message is read as
full context, as before, so a thread can mix old and new rows. Rollback is not seamless: an older
build reads a new row as the run's whole context, so it sees only the latest turn of a thread that
gained new rows. Restore the pre-upgrade transcript and native databases together to keep that
history across a rollback.
### Resent native messages

The fingerprint that tells a resent message from a changed one no longer has the mode, model, reasoning level and
device. Core still accepts the fingerprints of rows from before the upgrade. After a rollback, an older Core reports a
conflict when a page sends a message again that the newer Core had stored. The message itself is not lost.

### Run numbers in native output

Native output events have an optional `run`, and stored native inputs and agent streams the optional
`outputRun` and `projectedRun`. With them, Core keeps output of an ended run that arrives late out of the
answer. Events and records without them read as before. Older strict decoders reject the fields, so restore a
pre-upgrade native database to roll back.

### Run numbers in Discord and GitHub answers

Core counts the runs of each Discord and GitHub request in the new table `answer_runs` of `request-delivery.db`.
The reply event carries the optional `run` and `firstRun`, and the output events the optional `run`, so the relay
tells the text of an ended run from that of its successor. A final text with the optional `adds` ends what the
run has said. A final text of a numbered run without it is the whole answer. Events without a number read as
before.

Older builds ignore the table but reject the new event fields. To roll back, first let the running requests end.
An older build moves the events that it had not read to the dead letters.

### Stored messages and end of an answer

`answer_runs` also stores whether the surface shows the end of an answer (`settled_run`) and whether a user has
cancelled it. The new tables `answer_moves` and `answer_messages` store where a steer moved the answer and which
messages it has. After a start, the relay finishes the answers that have no such end. The rows stay
as long as the row of the answer, because a crash can repeat a run whose answer has settled.

Requests from before the upgrade have no rows, so the relay does not go on with their answers. Older builds ignore
the tables.

### Schedules

Agents on native and Discord can load `schedule`, which runs them again in the same conversation. Core creates
`$DATA_DIR/schedules.db`. Schedules without their own time zone use the `TZ` of the Core process; see
[time zone](docs/docker-deployment.md#time-zone).

- The native protocol gains the `data-schedule` message part, the `schedules` calls, and the `hasActiveSchedule`
  thread field. Deploy Core, web, and TUI together, and reload web tabs that were open during the upgrade.
- Native turns can hold the new part, and stored inputs the new `scheduledRun` field. The database schema
  version is unchanged, but older builds reject both. Restore a pre-upgrade native database to roll back.
- Builds from before schedule support ignore `schedules.db`, so schedules stop.
- A recurring check whose warning could not be delivered keeps `unreportedFailure` in
  `schedules.last_check_json` until a run is accepted. Existing rows need no conversion. Earlier
  builds with schedule support reject rows with that field. Restore the pre-upgrade database to roll back.
- A customized `AGENTS.md` in the data directory can still tell the agent to keep watches in `heartbeat/WORK.md`.

### Heartbeat

The heartbeat keeps one transcript across its wakes, and its follow-ups are schedules. Settings do not change, and
an install whose heartbeat is off stays off. If the notes have matters with a check time, the first wake after the
upgrade copies `heartbeat/WORK.md` and `heartbeat/topics/` to `heartbeat/archive/`, then moves those matters to
schedules. `HEARTBEAT.md` is not changed.

- `schedules.db` gains the platform `heartbeat` and the row `heartbeat-discovery`. The native protocol gains the
  same platform, and a schedule's `thread` becomes optional. Deploy Core and web together, and reload open web tabs.
- The transcript of the session `__heartbeat__` holds its whole history. A save deletes the session's earlier rows,
  which held only the last answer of each wake.
- To roll back, stop Core, run
  `sqlite3 "$DATA_DIR/schedules.db" "PRAGMA foreign_keys = ON; DELETE FROM schedules WHERE platform = 'heartbeat'"`,
  and restore the oldest copy of the notes that the move made. A build that has schedules but not this change cannot
  read these rows. Follow-ups created after the upgrade are lost, so write down their notes first.

### Local sign-in sessions

Local sign-ins are kept in `native_web_sessions`, as Clerk sign-ins are. They last 90 days from their last use and
survive a restart. Everyone who uses local sign-in signs in once more after the upgrade.

- The database schema version is unchanged. Rows of local sessions have a `provider_session_id` that starts with
  `local:`. Older builds ignore them, so a rollback needs one more sign-in.
- The `token` that `POST /api/auth/login` returns is no longer a JWT. It still works as a bearer credential.
- A changed `LILAC_NATIVE_LOCAL_USERNAME`, `LILAC_NATIVE_LOCAL_PASSWORD_HASH` or `LILAC_NATIVE_SESSION_SECRET` ends
  the earlier sessions at the next start.
- The first start removes push subscriptions from before the upgrade. A device restores its own after it signs in.

### Workflow triggers

- `workflow.trigger.create` rejects a timestamp in the past. It used to accept one and run at once.
- Only the user who created a trigger can cancel it from the same client. On native, a request acts as the
  starter of its thread, so everyone who can edit the thread counts as that user. Triggers without a known user, and
  callers without one, work as before.

## Core unified blob storage clean break

Runtime startup does not read or rewrite blob state from before transcript schema 6 or workflow schema 26. Core stops, and so does release `build-36f8bfddc577-46383573740-1`, which prints the migration command.
Run the migration before you start that release. Commit `f2c90667` is the last one that contains the
migration tools. Check it out, stop Core, back up its data, and run:

```sh
bun run migrate:blob-storage -- --config /path/to/core-config.yaml --data-dir /path/to/data
```

Use `--dry-run` for a read-only preflight, and set the same `SQLITE_URL` that Core uses. The migration
is transactional per database, not across the object store and every database. If it fails after
mutation starts, keep Core stopped, restore the backup, and rerun. It discards queued Redis work and
rebuildable caches, so drain accepted work first.

Moving a whole store between local and S3 is also offline: preserve object IDs, verify every durable
reference at the destination, then switch the configuration.

## Fork compatibility notes

### Telegram conversation memory

This fork additionally attaches `telegram-surface.db` as a conversation source when the Telegram
surface is usable. Telegram sessions are projected into the same derived tables as `telegram_thread`
rows with thread references `telegram:<sessionId>`, one thread per chat or forum topic, and are
subject to `surface.telegram.allowedChatIds` on every read. Retained Telegram messages are unchanged;
derived Telegram rows are rebuilt whenever a session's message count, latest timestamp, latest edit, or
deletion count changes. Removing the Telegram surface leaves stale `telegram_thread` rows that the
next materialization pass deletes. Downgrading to a runtime without the Telegram source requires rebuilding
the derived index.

### Discord relay records

The Discord surface store creates `discord_relay_messages`, `discord_relay_refs`, and
`discord_relay_results` on first start. No existing data changes. The fork leaves the new
cross-surface relay control unbound and does not derive Native read authority from these records.
Existing relay metadata stays readable in stored surface projections. The tables are not used by
older builds; rolling back does not need a table deletion. Ordinary Discord reads and the existing
Native Discord webhook mirror retain their authorization and routing paths. Discord thread-control
reads remain limited to posted messages; the new message-target internal transcript reader is withheld
for every config version. Use a channel id, mention or alias and posted-message item ids.

### UUID request delivery identities

The request payload's `requestDeliveryId` must remain a UUID. `request_id` is a separate correlation
header and can contain strings such as `github:...` or workflow request names. Two Core producers had
emitted text keys into the UUID field: GitHub's `github-delivery:<hash>:<operation>` and workflow
cancellation's `workflow-cancel:<request_id>:<dispatch_epoch>`. The durable prepared-envelope validator
rejected them before transport. A GitHub handler could recognize a trigger, add then remove its eyes
acknowledgement, and publish no request. A cancellation intent remained pending and failed again on
later engine ticks.

Core now derives a UUIDv8 by hashing the UTF-8 JSON array `[namespace, ...identity]` with SHA-256,
taking the first 128 bits, and setting the UUID version/variant bits. The exact mappings are:

| Producer | Mapping |
| --- | --- |
| GitHub mention, review, replacement review | `["github-delivery", X-GitHub-Delivery, "prompt"]` |
| GitHub replacement interrupt | `["github-delivery", X-GitHub-Delivery, "interrupt"]` |
| Workflow cancellation with a non-UUID stored key | `["workflow-cancel", original delivery_id]` |
| Workflow cancellation with an already-valid UUID key | Preserve that UUID exactly |

GitHub requests without a nonempty delivery header retain generated UUIDs. The shared mapping keeps
GitHub identities from the first UUID repair unchanged. Different delivery/operation tuples and
cancellation keys, including different dispatch epochs, derive separate identities. UUID validation,
actor permissions, correlation headers and transport fencing are unchanged.

The workflow schema-28 trigger still stores its original text key. The engine normalizes at the wire
boundary and calls completion/deletion with the **original stored key**, only after durable publication
returns success. Existing persisted legacy intents therefore work without a new schema version, SQL
migration or data rewrite. Already-admitted valid request records retain their identities. The rejected
non-UUID producer envelopes never reached durable preparation, so they have no admitted records to
convert. Deploy the updated Core normally; no production replay is part of this repair. Rolling back
the producer fix reintroduces rejection for pending legacy cancellation keys.

Cancellation's request ID, session, queue, empty messages and cancel flags remain fixed across attempts.
An acquisition/publication failure leaves the intent pending and its prepared envelope reusable across
engine/store restart. If publication was recorded but confirmation/completion did not finish, retry
uses the same UUID, observes the recorded publication, and completes the original key without appending
another request. These are the existing coordinator/receipt semantics, within retained delivery state;
this change adds no recovery worker or queue and does not promise retries after arbitrary corruption or
terminal contract failures. Interrupt publication is not proof that an agent has already stopped.

Prepared-envelope conflict checks remain strict. A GitHub redelivery rebuilding changed issue/review
context after a failed claim can conflict with its unpublished prepared envelope; that recovery-policy
limitation is tracked in [#110](https://github.com/DF-wu/lilac-mono/issues/110). The fixed cancellation
envelope does not need that policy change. Prompt/interrupt replacement publication also remains
nontransactional; this repair does not add cross-command recovery guarantees.

## Bundled model catalog data asset

The bundled models.dev fallback is now committed JSON, decoded through the existing typed catalog
schema when a catalog cache is seeded. Docker builds use these committed bytes and no longer fetch
models.dev. Refresh the snapshot explicitly with `bun run codegen:model-catalog`, review the JSON
change, and commit it. `bun run build:model-catalog` remains an alias for that command.

The rebuildable SQLite catalog cache now uses version 3. Core checks for updates on catalog reads at most
hourly after a successful fetch and waits 15 minutes after a failed check before trying again.
An older cache is rebuilt automatically. Core also checks the upstream GitHub curation file.
The newest supported revision can change model availability and limits independently of a release.
See [capability overrides](docs/core-config.md#model-capability-overrides). A rollback can rebuild
the cache from its own bundled data.

## Client compatibility release baseline

The previous-release client decode and cache projection schemas are now frozen in
`packages/client-protocol/compat/previous-release`. This adds tests only and requires
no data migration. See [Client wire compatibility](DEVELOPMENT.md#client-wire-compatibility)
for the release refresh process and the required protocol/projection bump and
migration entry when deliberately breaking old clients or cached projections.
