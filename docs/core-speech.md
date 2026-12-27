# Core speech tools

[繁體中文使用指南](./core-speech.zh-TW.md)

Ask a Core agent to transcribe an audio attachment, send a spoken reply, or do both in the same turn. The operator must install the `speech` plugin and enable the services you want to use. The examples below assume your conversation has access to the tools.

## Try it in a conversation

| What you want | What to send | What to expect |
| --- | --- | --- |
| A transcript | Attach `meeting.wav` in Native Web or Discord and write “Please transcribe this recording. Keep the names as spoken.” | A text reply with the words the ASR service recognized. If you get an empty transcript, play the original, select a clip with audible speech, and attach it again. |
| A spoken answer to a recording | Attach a clip asking “What is six times seven?” in Native Web or Discord and write “Answer my question in one sentence and attach the answer as audio.” | The agent reads the transcript and synthesizes its answer, for example “Six times seven is forty-two.” Open the returned audio attachment to hear it. Send a new clip for the next turn. |
| Audio from typed text | In Native Web, Discord or Telegram, type “Please read ‘The meeting starts at three’ and attach the recording.” | Native Web offers a player for browser-supported audio, Discord receives a file attachment, and Telegram receives a document you can open. If the agent gives you only a workspace path, ask it to attach the file from that path in its reply. |

Telegram voice notes, audio messages and audio files uploaded as documents reach the agent as metadata. To transcribe one, save the recording and attach it in a trusted Native Web or Discord conversation. If your goal in Native Web is to dictate into an editable draft or listen to a message already on screen, use the composer's **Voice input** or the message's **Read aloud** control. [Core voice input](./native-surface.md#core-voice-input) · [Read aloud](./native-surface.md#read-aloud)

## Install and configure

From a source checkout, build the bundle and copy the two runtime files into the `speech` plugin directory. Set `speech_data_dir` to the Core data directory **as seen by the machine running these commands**. The default Compose bind mount uses `./data` on the host and `/data` inside Core.

```bash
set -e
bun install --frozen-lockfile && bun run build:speech
speech_data_dir=./data
mkdir -p "$speech_data_dir/plugins/speech/dist"
cp examples/plugins/speech/package.json "$speech_data_dir/plugins/speech/"
cp examples/plugins/speech/dist/index.js "$speech_data_dir/plugins/speech/dist/"
```

Merge the fields you use into `DATA_DIR/core-config.yaml` with `configVersion: 3`. The example uses a named OpenAI-compatible server for transcription and OpenAI Audio Speech for synthesis. If Core voice is already configured, retain that configuration and add only the TTS section you need. You can enable either callable on its own.

```yaml
models:
  providers:
    openaiCompatible:
      voice-asr:
        baseUrl: https://asr.example.org/v1
        apiKeyEnv: CORE_VOICE_ASR_KEY
voice:
  transcription:
    model: openai-compatible/voice-asr/whisper-1
    language: en
    prompt: Catalina Mono, Lilac Core
plugins:
  config:
    speech:
      tts:
        baseUrl: https://api.openai.com/v1
        model: gpt-4o-mini-tts
        voice: alloy
        apiKeyEnv: SPEECH_TTS_KEY
```

- The tool uses Core's voice model aliases, provider routing, credentials and hints. The source-based Core image at `9bb08331` supplies the resolver and SDK at runtime. Core config reload refreshes the callable catalog. [Core voice configuration](./core-config.md#native-voice-input)
- For Core models under `openai-compatible/`, the plugin refuses HTTP redirects on named servers and the `OPENAI_COMPATIBLE_BASE_URL` fallback. Configure the final URL directly. OpenRouter and native provider SDKs retain their own transport policies. Native voice input is unchanged.
- An explicit legacy `plugins.config.speech.asr` with `baseUrl`, `model` and optional `apiKeyEnv` takes precedence. If a reload adds this override and changes the voice provider together, an older Core-backed call that reads the new settings fails before upload. Retry after reload to use the override. Its endpoint suffix is `/audio/transcriptions`. The OpenAI-compatible TTS suffix is `/audio/speech`. Include the API prefix such as `/v1` in each base URL and use an address reachable from Core.
- `apiKeyEnv` names an environment variable that Core reads for the bearer token. Omit it for an endpoint that accepts unauthenticated requests. Make the named variables available to the Core service, for example through the container's `environment` or `env_file`. Recreate the container after changing its environment. URL credentials, query strings, fragments and literal key fields are rejected.
- A valid Core config change reloads plugins. After copying a new bundle, run the reload explicitly in a trusted Core tool session, then inspect the catalog. To turn the plugin off, add `speech` to the existing `plugins.disabled` list. A subagent needs Level 2 access to the corresponding callable under the `speech` plugin. [Plugin loading and permissions](../PLUGIN_AUTHORING.md#config)
- The repository's `TOOLS.md` template includes discovery and attachment examples for agents. Manage any local edits in your Core prompt workspace. [Tool guide template](../packages/utils/prompt-templates/TOOLS.md#optional-speech-plugin)

```bash
tools onboarding.reload_tools --input='{}'
tools --list
tools --help speech.transcribe
tools --help speech.synthesize
```

## Transcribe a recording

In a trusted tool session, supply the path of a recording readable by the Core process. In a JSON request, a relative `path` resolves against Core's authenticated workspace directory. If you `cd` into a subdirectory before calling `tools`, use an absolute path as seen by Core. The optional `language` and `prompt` are ASR hints, such as the language code `zh` and the spelling of a name.

```bash
tools speech.transcribe --stdin <<'JSON'
{"path":"/data/workspace/recording.wav","language":"zh","prompt":"Catalina Mono, Lilac Core"}
JSON
```

The CLI prints `{"text":"…"}`. A provider that detects no words can return `{"text":""}`. Core ASR uses the configured hints when the call omits them and returns the transcript without the separate voice cleanup call. Hint support varies by provider. Input must be a nonempty regular audio file up to 25 MiB. Recognized extensions include `.mp3`, `.wav`, `.mp4`, `.m4a`, `.webm`, `.ogg`, `.oga`, `.opus`, `.aac`, `.flac`, `.mpeg` and `.mpga`. The plugin can infer the container for materialized files with unrecognized extensions. The provider determines which codecs it can decode.

For an incoming `resource://` attachment, ask Core to materialize the URI inside the authorized request. Use the successful item's returned `path`. The following Bash example uses `jq` and reads the URI from `audio_uri`, which you set to the attachment URI shown in the request.

```bash
set -euo pipefail
materialized=$(tools resource.materialize "$audio_uri")
input_path=$(jq -er '.results[0] | select(.status == "ok") | .path' <<<"$materialized")
jq -n --arg path "$input_path" '{path: $path}' | tools speech.transcribe --stdin
```

## Speak and attach a reply

For the OpenAI configuration above, set `SPEECH_TTS_KEY` in the Core service environment. Run this in an authorized tool session to generate a WAV with the configured model.

```bash
tools speech.synthesize --stdin <<'JSON'
{"input":"The meeting starts at three.","model":"gpt-4o-mini-tts","voice":"alloy","instructions":"Speak clearly and calmly.","speed":1,"response_format":"wav","stream_format":"audio"}
JSON
```

Existing calls can keep using `text` and `format`.

```bash
tools speech.synthesize --stdin <<'JSON'
{"text":"明天下午三點開會。","format":"mp3"}
JSON
```

For a service that always produces WAV, request WAV explicitly. The plugin checks the actual audio container. A WAV response to the default MP3 request fails that check.

```bash
tools speech.synthesize '明天下午三點開會。' --format=wav
```

Pass the canonical `input` field as JSON with `--stdin`. The CLI reserves `--input` for the entire argument payload. Canonical `input` accepts nonblank text up to 4,096 UTF-16 code units and preserves its whitespace. The legacy `text` alias trims surrounding whitespace before applying the limit. If both are supplied, their trimmed values must agree and the canonical value is sent verbatim.

Use `response_format` or its existing alias `format` to pick the encoding. Supply the same encoding if you send both. The optional `model` must match `tts.model`. The optional `voice` overrides `tts.voice` and accepts a name or a custom voice object such as `{"id":"voice_1234"}` on a provider that supports it. `instructions` supplies speaking directions, and `speed` accepts 0.25 through 4.

The optional `stream_format` accepts `audio` or `sse`. SSE requires provider support for Speech audio delta and done events. The tool validates the full response before atomically publishing the file. Invalid or incomplete responses fail without an output file. The CLI prints the absolute `path`, `mimeType` and `bytes`. Each completed file has a unique `speech-<uuid>` name and owner-only read/write permissions in Core's request working directory. The file remains there after delivery, subject to your workspace's cleanup policy.

| `format` | File | Returned MIME type |
| --- | --- | --- |
| `mp3` (default) | `.mp3` | `audio/mpeg` |
| `wav` | `.wav` | `audio/wav` |
| `opus` | `.ogg` (Ogg Opus) | `audio/ogg` |
| `aac` | `.aac` | `audio/aac` |
| `flac` | `.flac` | `audio/flac` |
| `pcm` | `.pcm` (raw signed PCM16 little-endian, 24 kHz for OpenAI) | `audio/pcm` |

To deliver the audio, send the result to `attachment.add_files` **during the active reply**. This Bash example generates one file and attaches that same file. It requires `jq`.

```bash
set -euo pipefail
audio=$(tools speech.synthesize --text='明天下午三點開會。')
jq -e '{paths: [.path], mimeTypes: [.mimeType]}' <<<"$audio" | tools attachment.add_files --stdin
```

Native stores a delivered file as a managed attachment. The Telegram reply relay uses document delivery. [Telegram media support](./telegram-feature-parity.md)

## Optional Fish Audio free synthesis

To select Fish, set `plugins.config.speech.tts` to the configuration below. The Core service account needs Python 3 at `/usr/bin/python3`, the operator-owned script at `~/.agents/skills/fish-audio-free-api/scripts/speak.py` in its own environment, and `FISH_API_KEY` in the service environment. The script checks the published model and price before sending text.

```yaml
plugins:
  config:
    speech:
      tts:
        provider: fish
        model: s3-pro-free
        voice: natsume
```

Once the operator configures Fish, a trusted primary agent with access to `speech.synthesize` can use it through its normal Core request. The Core operator CLI is also supported. Before each call, obtain explicit authorization to send that exact text to Fish and confirmation of the current free terms.

Set `authorize_external` and `confirm_free_terms` to `true` only after both confirmations. These flags are the caller’s attestations. The plugin checks both flags but cannot independently verify the user’s consent. It does not prompt for approval. If either confirmation is missing, do not send the text.

Fish requires explicit WAV and supports `natsume` or `kanna` through this script. Leave out speaking instructions, speed overrides, and SSE.

```bash
tools speech.synthesize --stdin <<'JSON'
{"input":"The meeting starts at three.","response_format":"wav","authorize_external":true,"confirm_free_terms":true}
JSON
```

## Limits and diagnosis

| Symptom | What to check |
| --- | --- |
| A callable is missing | Verify the deployed directory name and the two files, service configuration, `plugins.disabled`, reload, and the subagent's Level 2 plugin and callable selections. Core denies external speech tools to restricted callers. |
| Missing key or HTTP error | Check the named variable in the running Core process. Check the API prefix, model, voice and permissions against the configured service. The plugin reports the HTTP status and omits the provider's error body. |
| Invalid synthesis input or response | Use the configured model and a supported voice and format. For SSE, check the provider sends a complete stream with a terminal audio done event. |
| Timeout or oversized response | Provider calls have a two-minute deadline. Legacy ASR JSON is bounded to 1 MiB, Core ASR text to 50,000 characters and synthesized audio to 25 MiB. The plugin honors caller cancellation. |
| Synthesis succeeded but attachment failed | `attachment.add_files` needs an active request. It permits at most 8 MiB per file and 16 MiB total per call. Shorten the text or use a compressed format when the generated file exceeds the attachment limit. |

The configured ASR provider receives the recording and optional hints. The TTS provider receives the text to speak. Core and the receiving surface handle tool arguments, transcripts and delivered attachments using their existing request and logging policies.

For contributor setup, acceptance checks, and the studies behind this interface, see the [development guide](./core-speech-development.md), [verification record](./core-speech-verification.md), and [design research](./research/core-speech-tools.md).
