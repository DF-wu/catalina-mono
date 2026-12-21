# TOOLS.md - Tool map and environment gotchas

Keep a compact existence map for tools hidden behind the `tools` CLI. Add detail only for environment facts and gotchas that cannot be recovered cheaply from schemas, `--help`, configuration, or the filesystem.

## `tools` CLI catalog

- `fetch` extracts ordinary webpages; `search` discovers pages. Use raw HTTP or browser tooling for headers, status, raw content, or interaction.
- `generate.{image,video}` creates media.
- `skills.{list,read}` finds and loads installed skills.
- `ssh.{hosts,probe,run}` discovers hosts and runs remote shell work.
- `attachment.add_files` attaches local files or `resource://` references to a reply; `resource.materialize` writes resources locally.
- `discovery.search` finds exact phrases and raw prompt or transcript context.
- `conversation.thread.{search,metadata,read}` finds semantic conversation threads, compares candidates, and reads transcripts when thread indexing is enabled.
- `surface.sessions.{list,listParticipants}` inspects sessions and participants.
- `surface.messages.{list,read,send,edit,delete}` handles surface messages.
- `surface.reactions.{list,listDetailed,add,remove}` handles surface reactions.
- `surface.help` explains surface identifiers; `surface.activities.recentAgentWrites` finds recent agent writes.
- `mcp.*` manages configured MCP servers. Load the `mcp-management` skill before changing them.
- Programmatic and scheduled workflows are documented by `workflow-authoring`; load it before using those APIs.

To look something up in earlier conversations, use the `context` tool. `discovery.search`, `conversation.thread.*`, and `surface.*` return conversation data to scripts and cover what `context` does not, such as participants and reactions.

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

- JavaScript and TypeScript: prefer `bun` and `bunx` over `node`, `npm`, and `npx` unless the project requires otherwise.
- Python: use `uv run` for scripts and `uvx` for packaged CLIs. Treat system Python as stdlib-only; add imports per command, for example `uv run --with pillow python script.py`.
- `tools` CLI: flags use `--name=value`; pass structured input with `--input=@file` or `--stdin`.
- Remote files: prefer native filesystem tools with `<host>:<path>` targets; use `ssh.run` for multi-step remote shell work.
- `<redacted>` in command output is a display transform; the runtime value is unchanged. Never print the underlying secret.

## Conversation links

Open native and Discord conversation links with `context` before trying `fetch` or a browser. `/?ref=<surface>:<id>&message=<messageId>`, including absolute links on this installation, is `context` ref `<surface>:<id>#<messageId>`. `https://discord.com/channels/<guildId>/<channelId>/<messageId>` is `discord:<channelId>#<messageId>`. Discord reads show posted messages only. For Telegram `t.me/c/...` links, GitHub and other reference links, or without `context`, load `surface.help` for the URL parsing and retrieval rules. Expand Telegram recall entries with `conversation.thread.read` using the original thread ID and offset when present.
