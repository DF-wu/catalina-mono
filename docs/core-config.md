# Core configuration

Keep `core-config.yaml` focused on your deployment's settings. Optional fields and their
explanations are available through YAML language-server hover and completion. The
[starter template](../packages/utils/config-templates/core-config.example.yaml) includes the schema
association and a small set of editable settings.

## Editor documentation

Keep this first line in `DATA_DIR/core-config.yaml`:

```yaml
# yaml-language-server: $schema=./.schemas/core-config.schema.json
```

Core writes the matching schema to `DATA_DIR/.schemas/core-config.schema.json` at startup and
refreshes it after upgrades. The schema is local, so editor documentation works offline once it
has been published. When editing a remote copy, copy the `.schemas` directory alongside the config
or adjust the modeline to the schema's location.

Use an editor connected to `yaml-language-server`, such as VS Code with Red Hat's YAML extension
or Neovim with yamlls. Hover a key for behavior, examples, units, defaults, and caveats. Invoke
completion within a mapping to discover optional keys and allowed values. Set `configVersion`
explicitly so the editor can select the matching version.

Enable `yaml.hover` and `yaml.completion` in the language-server settings. To keep inserted
objects small, set `yaml.disableDefaultProperties: true`; optional fields remain discoverable.
Plugin-specific configuration and arbitrary provider options depend on their owner's schema and
may only have documentation on the containing field.

## Agent configuration tools

Agents can read and edit `core-config.yaml` and `mcp-config.yaml` through two tool-server
callables in the `config` plugin:

- `config.describe` takes `file` (`core` or `mcp`) and an optional `path` or `query`. A path such as
  `agent.subagents.maxDepth` or `models.def["gpt-5"].model` returns the field's description, type,
  default, current value, whether the file sets it, and its child keys. A query searches field paths
  and descriptions. With neither, it lists the top-level sections. Core fields come from the schema
  of the file's `configVersion`.
- `config.patch` applies up to 50 `set` and `unset` operations and keeps comments outside the
  changed nodes. Core rejects paths the schema does not know and validates the whole result before
  writing. `dryRun` returns the diff without writing. `expectedRevision` fails the write when the
  file changed since that revision. `unset` resets a field to its default.

Core reloads core-config changes automatically, except fields marked restart-only, such as
`surface.native.port`. `config.patch` lists any touched restart-only paths. MCP writes reload the
MCP registry and return the outcome for each server. The native settings page saves through the
same validation, revision check, and atomic write.

Both callables are hidden in restricted sessions and heartbeat runs. Subagent profiles need the
callables in `level2`, and `config.patch` also needs `workspaceWrites: true`. The built-in
`restricted` profile grants neither. Keep secrets out of both files. Reference environment
variable names, or `{env: NAME}` value sources in `mcp-config.yaml`.

## Maintaining field documentation

Field descriptions live beside the Zod input schemas in `packages/utils/core-config/v1.ts`,
`v2.ts`, and `v3.ts`. Shared fields inherit descriptions; version-specific overrides must retain
or update them. Include omission behavior and defaults in the descriptions. The generator emits
these descriptions as Markdown hover text and preserves schema defaults for completion.

After changing a field or its documentation, run `bun run codegen:config-schemas`.
`bun run codegen:config-schemas:check` checks that the committed schema matches the source.
The generated JSON Schema can also be read directly without an LSP client.

See [configuration migrations](core-config-migrations.md) before changing a file's version.

## Model capability overrides

Core seeds its catalog from the bundled models.dev snapshot and refreshes it in the background.
Lilac overlays [curated metadata](../packages/utils/model-catalog-curated.v1.json) on that registry.
The refresh also reads this file from the upstream GitHub main branch. A valid cached publication
with a revision at least as new as the bundled copy wins. Exact harness entries can override shared
vendor values. See [catalog updates](core-config-migrations.md#model-catalog-and-option-rules).

Use `models.capability.overrides` to pin selected metadata. Match the exact resolved
`provider/model` string, including any named server. Aliases and `models.rules` globs do not
match here. An override for `openai/gpt-6.3-astra` does not cover `codex/gpt-6.3-astra`.
An override can add a picker entry for an enabled provider. It supplies neither credentials
nor a model endpoint.

Merge these illustrative limits into the existing `models` mapping only after verifying them
with your provider. The two private models use a fictional server named `demo`.

```yaml
configVersion: 3
models:
  capability:
    overrides:
      "codex/gpt-6.3-astra":
        limit: { context: 128000, default: 96000 }
      "openai-compatible/demo/private-chat":
        limit: { context: 65536, output: 4096 }
        attachment: false
        modalities: { input: [text], output: [text] }
      "openai-compatible/demo/private-chat-long":
        inherit: openai-compatible/demo/private-chat
        limit: { context: 131072, default: 98304 }
```

1. Without `inherit`, the base is the model's own catalog entry. Registry lookup is disabled
   for `models.capability.forceUnknownProviders` (by default `[openai-compatible]`).
   With `inherit`, Core resolves that other spec and its overrides instead. Cycles fail.
2. Supplied fields win. Omitted fields keep their base values. Each modality array replaces the
   matching array. In v2 and v3 partial patches are allowed, but resolution still needs
   `limit.context`. Without a base, supply `input` and `output` for each cost definition
   you provide, and `input` for modalities. The v1 schema checks completeness earlier.
3. `limit.default` caps the window used for compaction at the smaller of that value and
   `limit.context`, before token reserves. Set both to the verified maximum to replace a smaller
   curated default. `limit.output` describes the output limit. `cost.context_over_200k` patches
   the first price tier while keeping its actual threshold.

Validate the full configuration and resolve each spec. A syntactically valid patch can still fail
if its base is missing.

## OpenAI prompt cache lifetime

GPT-5.6 and later models keep cached prompt prefixes for at least 30 minutes by default. For runs
spaced further apart, such as heartbeat, you can request a 12-hour minimum on an OpenAI Responses
alias. The following example uses implicit caching and medium reasoning.

```yaml
configVersion: 3
models:
  def:
    heartbeat-gpt-model:
      model: openai/gpt-6.3-astra
      reasoning: medium
      options:
        openai:
          promptCacheOptions:
            mode: implicit
            ttl: 12h
          parallelToolCalls: true
          store: false
          textVerbosity: medium
```

Core sends no lifetime unless you set one. With `OPENAI_RESPONSES_TRANSPORT=sse` (the default),
the SDK accepts `30m` and `12h` and rejects other lifetimes before sending the request. Core drops
this option from `codex/` requests.

OpenAI bills 12-hour cache writes at 2.5 times the uncached input rate, compared with 1.25 times
for 30 minutes. Both lifetimes have the same cache-read rate. See OpenAI's
[prompt caching guide](https://developers.openai.com/api/docs/guides/prompt-caching/).

## Settings pages

Owners can edit both files under Settings > Core and Settings > MCP. Each has form pages and a
YAML tab that edits the same draft, so changes in one appear in the other before saving. A save
validates the whole file, checks that it has not changed since it was loaded, and keeps comments
and formatting outside the edited lines. If a file mixes indent widths so that an edit cannot keep
its original lines valid, the save writes the whole file in the standard layout with the same
values. The form edits Core `configVersion: 3`. For older files the form is read-only and links
to the YAML tab.

### Native voice input

In **Settings → Core → Web app → Voice input**, set **Speech-to-text model** to enable
transcription for the composer's **Voice input** control. This requires `configVersion: 3`. If the model
is omitted, users can still record in **Audio only** mode where the composer accepts attachments.
[Native voice modes and operator checks](native-surface.md#core-voice-input)

Core accepts a `models.def` alias or a provider/model ref for speech-to-text. OpenAI, Groq, xAI,
Google, and Vercel use their own transcription APIs. OpenRouter and OpenAI-compatible servers use
the multipart `/audio/transcriptions` endpoint. Check that the selected server and model implement
that endpoint. Core resolves credentials through the provider configuration. The **Language** hint
accepts two or three lowercase letters. Leave it blank for detection. Models that support
**Vocabulary hints** receive up to 2,000 characters of transcription context.

This example uses a named local server for transcription and disables the separate cleanup call.
The server URL is evaluated from Core. For a server that requires an API key, set `apiKeyEnv` to
the name of the environment variable available to Core.

```yaml
configVersion: 3
models:
  providers:
    openaiCompatible:
      local-asr:
        baseUrl: http://127.0.0.1:8000/v1
voice:
  transcription:
    model: openai-compatible/local-asr/whisper-1
    language: en
  cleanup:
    enabled: false
```

**Clean up transcripts** (`voice.cleanup.enabled`) defaults to on when transcription is enabled.
**Cleanup model** (`voice.cleanup.model`) defaults to `fast` and also accepts `main`, a configured
alias, or a provider/model ref. Core applies the selected text model's options and credentials.
**Cleanup instructions** adds up to 4,000 characters to the built-in prompt. Turn off cleanup to
avoid the second model call. The voice fields apply on config reload.
[Upgrade and rollback](core-config-migrations.md#native-voice-configuration)

### Maintaining settings forms

The form takes types, defaults, and descriptions from the generated schema. Two more pieces decide
how a field appears:

- **Editor hints in the schema.** Attach `.meta(configUi({ kind, restart }))` from
  `packages/utils/core-config/ui-meta.ts` where a field is defined. `kind` picks a widget for
  values whose type alone is ambiguous, such as `model`, `discordChannel`, `env`, or `multiline`;
  on a list it describes the items. Set `restart: true` when Core reads the field only at startup;
  children inherit it. The generator marks friendly durations and byte sizes automatically.
- **Placement in the web manifest.** `apps/web/src/config-ui/core-manifest.ts` and
  `mcp-manifest.ts` group fields into pages and sections and give them labels. Their paths are
  typed by the generated `config-fields.ts`, so renaming or removing a field fails the typecheck.

`apps/web/src/config-ui/manifest-coverage.test.ts` fails when a schema field has no place in the
manifest, or when a fixed editor such as the fallback list or an MCP value source meets a child
field that `FIXED_EDITOR_FIELDS` in `manifest.ts` does not list. When you add a field, place it,
or list it under `unplaced` with the reason it stays YAML-only.
