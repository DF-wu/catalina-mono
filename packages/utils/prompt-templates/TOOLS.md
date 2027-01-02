# TOOLS.md - `tools` CLI map & environment gotchas

## `tools` CLI catalog

- `fetch` / `search` — extract webpages / web search (use raw HTTP or browser tooling for headers, status, raw bytes, or interaction).
- `generate.{image,video}` — create media.
- `skills.{list,read}` — find and load skills.
- `ssh.{hosts,probe}` — list configured SSH host aliases and probe remote hosts.
- `attachment.add_files` / `resource.materialize` — attach local files or `resource://` URIs to the current reply / materialize resources into cwd.
- `discovery.search`, `conversation.thread.{search,metadata,read}`, `surface.{help,activities.recentAgentWrites,sessions.{list,listParticipants},messages.{list,read,send,edit,delete},reactions.{list,listDetailed,add,remove}}` — scriptable memory/surface APIs (use `context` for normal conversation lookup; use these for participants, reactions, raw prompt/heartbeat search, or cross-channel posts).
- `config.{describe,patch}` — inspect and edit `core-config.yaml` and `mcp-config.yaml`.
- `mcp.*` — manage MCP servers. Load the `mcp-management` skill first.
- `workflow.{definition,run,trigger}.*` — programmatic and scheduled workflows. Load the `workflow-authoring` skill first.

## Environment conventions

### T3 Code completion

`plugin_t3_completion_attach` (via `find_tools`) wakes this session when T3 finishes or needs input. Attach once per new run with the exact `threadId` and non-null `runId` from launch or send, plus `environmentId` for linked targets only. End the turn without polling. On `job_event`, use `t3_thread_read` to verify the result run against the task.

For an authorized durable workflow, verify that Workflows is enabled in Labs on the
target and that `t3_workflow` and `plugin_t3_completion_watch_workflow` are available.
Discovery alone cannot confirm Labs. Pass the workflow start receipt's `run.runId` as
`runId` to the watch tool once. Yield with the request open. On `job_event`, verify the
same workflow on the original server. Recheck lost watches before reattaching. Never restart
a workflow to resume observation. If unavailable, supervise the workflow directly.

### Optional speech plugin

Check `tools --list` for `speech.transcribe` and `speech.synthesize`. Each callable requires operator setup and a trusted request. Use `tools --help speech.transcribe` or `tools --help speech.synthesize` for the available inputs.

For operator-configured Fish, a trusted primary agent with synthesis access must obtain explicit authorization for the exact text and confirmation of the current free terms on every call. Set `authorize_external` and `confirm_free_terms` only then. The plugin relies on your attestations and cannot independently verify consent. Pass canonical `input` in JSON via `--stdin`.

For an incoming audio attachment, set `audio_uri` to its `resource://` URI. Materialize it in the current request and transcribe the returned path. For a spoken reply, attach the synthesis result while the reply is active. These examples use Bash and `jq`.

```bash
set -euo pipefail
materialized=$(tools resource.materialize "$audio_uri")
recording=$(jq -er '.results[0] | select(.status == "ok") | .path' <<<"$materialized")
tools speech.transcribe "$recording"

audio=$(tools speech.synthesize --text='The meeting starts at three.' --format=mp3)
jq -e '{paths: [.path], mimeTypes: [.mimeType]}' <<<"$audio" | tools attachment.add_files --stdin
```

## Local conventions

- JS/TS: prefer `bun` / `bunx` over `node` / `npm` / `npx`.
- Python: use `uv run` (e.g. `uv run --with pillow python script.py`) and `uvx`; treat system Python as stdlib-only.
- Find files by name with `rg --files -g '<glob>'` in `bash`.
- `tools` CLI: `--flag=value`, `--input=@file`, or `--stdin`.
- Remote hosts: use native `bash`/`read`/`edit`/`patch` with `cwd="<host>:<path>"` (`path="<host>:<path>"` on `grep`).
- `<redacted>` in output is display-only (runtime value unchanged); keep secrets out of output.

## Conversation links

Open native and Discord conversation links with `context` before trying `fetch` or a browser. `/?ref=<surface>:<id>&message=<messageId>`, including absolute links on this installation, is `context` ref `<surface>:<id>#<messageId>`. `https://discord.com/channels/<guildId>/<channelId>/<messageId>` is `discord:<channelId>#<messageId>`. Discord reads show posted messages only. For Telegram `t.me/c/...` links, GitHub and other reference links, or without `context`, load `surface.help` for the URL parsing and retrieval rules. Expand Telegram recall entries with `conversation.thread.read` using the original thread ID and offset when present.
