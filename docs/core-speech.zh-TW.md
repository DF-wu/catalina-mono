# 在 Core 對話中使用語音

[English guide and operator reference](./core-speech.md)

你可以把錄音交給 Catalina 轉成文字，也可以請它用音檔回答。管理者須先安裝 `speech` 外掛，設定轉錄（ASR）、合成（TTS）或兩者。在有權使用外掛的受信任對話裡，直接說明想收到文字還是音檔即可。

## 三種可以直接試的對話

| 想做的事 | 怎麼問 | 會收到什麼 |
| --- | --- | --- |
| 把錄音轉成文字 | 在 Native Web 或 Discord 附上一段 `meeting.wav`，寫「請逐字轉寫這段錄音。裡面提到的專案叫 Catalina Mono。」 | 文字回覆，內容依辨識結果而定。如果回覆說沒有辨識到語音，先播放原檔確認有人聲，截取聽得清楚的片段後重新附上。 |
| 用錄音提問，聽語音回答 | 錄一段「六乘七是多少？」在 Native Web 或 Discord 附上檔案，寫「請回答錄音裡的問題，用一句話，並把答案附成音檔。」 | 助理先辨識問題，再合成語音，例如「六乘七是四十二。」點開回覆的音訊附件就能聽。下一輪再送一段錄音。 |
| 把打好的字念給我聽 | 在 Native Web、Discord 或 Telegram 寫「請念出『會議下午三點開始』，並把音檔附在回覆裡。」 | Native 可用播放器開啟瀏覽器支援的格式，Discord 收到檔案附件，Telegram 收到可開啟的文件。如果只收到 `speech-…` 的本機路徑，可接著說「請把剛才那個路徑的檔案附在這則回覆裡。」 |

Telegram 傳入的語音訊息、音樂檔和作為文件上傳的音檔，目前只會讓助理看見附件資訊。要轉寫其中的內容，先將錄音存到裝置，再附到受信任的 Native Web 或 Discord 對話。[Telegram 附件支援](./telegram-feature-parity.zh-TW.md)

如果想把口述內容放進 Native Web 的輸入框，先修改再送出，請使用編輯器的語音輸入按鈕，並在 Core 設定語音轉文字。要聽畫面上的某一則訊息，可使用朗讀按鈕，並在 Native Web 設定朗讀服務。[Core 語音輸入](./native-surface.md#core-voice-input) · [訊息朗讀](./native-surface.md#read-aloud)

## 管理者安裝與設定

在原始碼目錄最上層執行以下指令。`speech_data_dir` 要填入**執行複製指令的主機所見的 Core 資料目錄**。預設 Compose 設定會將主機的 `./data` 掛載為容器裡的 `/data`。

```bash
set -e
bun install --frozen-lockfile && bun run build:speech
speech_data_dir=./data
mkdir -p "$speech_data_dir/plugins/speech/dist"
cp examples/plugins/speech/package.json "$speech_data_dir/plugins/speech/"
cp examples/plugins/speech/dist/index.js "$speech_data_dir/plugins/speech/dist/"
```

將需要的設定合併到 `configVersion: 3` 的 `DATA_DIR/core-config.yaml`。轉錄工具共用 Core 的 `voice.transcription`、服務路由、金鑰與提示。若已設定 Core 語音轉錄，保留原設定即可。合成服務在 `plugins.config.speech.tts` 設定，下例使用 OpenAI Audio Speech。兩個工具可各自啟用。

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
    language: zh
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

`baseUrl` 需能從 Core 或其容器連線。服務若使用 `/v1`，請一併填入。合成工具會接上 `/audio/speech`。`apiKeyEnv` 是 Core 程序可讀取的環境變數名稱。允許匿名請求的服務可省略此欄。原有的 `plugins.config.speech.asr` 設定可繼續使用，存在時會優先採用。設定重新載入時，工具清單會依啟用的服務更新。若同時新增舊版 ASR 設定並更換 Core 語音服務，沿用舊版工具的請求讀到新設定時會在上傳前停止。重載後再試即可使用指定的 ASR 服務。

Core 的 `openai-compatible/` 模型使用具名伺服器或 `OPENAI_COMPATIBLE_BASE_URL` 時，外掛會拒絕 HTTP 重新導向，請直接設定最終網址。OpenRouter 與各供應商的原生 SDK 沿用原有傳輸政策。Native 語音輸入維持原有行為。

複製套件後，在受信任的 Core 工具工作階段重新載入外掛，查閱已設定的工具。子代理需要 `speech` 外掛對應工具的 Level 2 權限。若要停用整個外掛，把 `speech` 加入 `plugins.disabled`。儲存庫的 `TOOLS.md` 範本收錄查詢與附件操作範例，Core 提示工作區中的自訂內容由管理者維護。[工具指南範本](../packages/utils/prompt-templates/TOOLS.md#optional-speech-plugin)

```bash
tools onboarding.reload_tools --input='{}'
tools --list
tools --help speech.transcribe
tools --help speech.synthesize
```

## 用 CLI 驗證

將下方 `path` 換成 Core 程序可讀取的實際音檔路徑。`language` 和 `prompt` 可覆寫 Core 的提示。成功時會得到 `{"text":"…"}`，工具直接回傳逐字稿，省略額外的文字潤飾。沒有辨識到字詞時，服務可以回傳 `{"text":""}`。

```bash
tools speech.transcribe --stdin <<'JSON'
{"path":"/data/workspace/recording.wav","language":"zh","prompt":"Catalina Mono, Lilac Core"}
JSON
```

要測合成，可送入一段短句。預設使用 `tts.voice` 及 MP3 格式。用 `--stdin` 傳入含 `input` 的 JSON，因為 `--input` 保留給完整的工具參數。`input` 保留原始空白，且須包含非空白文字。舊有的 `text` 欄位仍會去除頭尾空白。`response_format` 對應原有的 `format`。支援的服務還可指定自訂聲音、朗讀指示、0.25 至 4 倍語速或 SSE。選填的 `model` 必須和設定相符。[合成欄位](./core-speech.md#speak-and-attach-a-reply)

使用上方的 OpenAI 設定時，先在 Core 服務環境中設定 `SPEECH_TTS_KEY`，再以下列指令產生 WAV。

```bash
tools speech.synthesize --stdin <<'JSON'
{"input":"會議下午三點開始。","model":"gpt-4o-mini-tts","voice":"alloy","instructions":"請用平穩清楚的語氣朗讀。","speed":1,"response_format":"wav","stream_format":"audio"}
JSON
```

原有的欄位仍可沿用。

```bash
tools speech.synthesize --stdin <<'JSON'
{"text":"會議下午三點開始。","format":"mp3"}
JSON
```

若服務固定回傳 WAV，請明確指定格式。外掛會驗證音檔內容，收到的音檔和要求的格式相符才會存檔。

```bash
tools speech.synthesize '會議下午三點開始。' --format=wav
```

外掛收齊並驗證音訊後，才在請求工作目錄發布只有檔案擁有者可讀寫的成品。SSE 須收到音訊結束事件。成功會回傳絕對路徑 `path`、媒體類型 `mimeType` 和檔案大小 `bytes`。要在目前回覆送出音檔，將回傳值交給 `attachment.add_files`。輸入若是 `resource://` 附件，先用 `resource.materialize` 取得這個請求可讀取的檔案，再把回傳的絕對路徑交給 `speech.transcribe`。[讀取對話附件](./core-speech.md#transcribe-a-recording) · [附上合成音檔](./core-speech.md#speak-and-attach-a-reply)

管理者啟用 Fish Audio 後，有合成工具權限的主代理可在受信任的 Core 請求中使用免費模型與明確指定的 WAV 格式。Core 管理者 CLI 也支援這項操作。

每次呼叫前，須取得使用者明確授權，允許將本次的完整文字傳給 Fish，並確認目前的免費條款。兩項都確認後，呼叫端才能將 `authorize_external` 和 `confirm_free_terms` 設為 `true`。這兩個欄位是呼叫端的聲明。外掛會檢查欄位，無法獨立驗證使用者是否同意，也不會另行詢問。缺少任一確認時，請勿傳送文字。[Fish Audio 設定與呼叫](./core-speech.md#optional-fish-audio-free-synthesis)

| 遇到的情況 | 可以怎麼處理 |
| --- | --- |
| 工具清單找不到 ASR 或 TTS | 檢查安裝目錄是否叫 `speech`、對應服務是否填妥、外掛是否已載入，以及子代理的 Level 2 權限。受限對話無法呼叫這兩個工具。 |
| 找不到錄音 | 確認路徑在 Core 程序或容器內可讀取。在 CLI 的 JSON 輸入使用絕對路徑，可以避免 Shell 子目錄與 Core 工作目錄不同。 |
| 缺少金鑰或收到 HTTP 錯誤 | 檢查 Core 程序的金鑰環境變數、API 前綴、模型和聲音權限。錯誤回報可用的 HTTP 狀態碼，省略供應端的錯誤本文。 |
| 太大、逾時或回應格式錯誤 | 轉錄單檔上限 25 MiB。合成的 `input` 原文和去除頭尾空白後的 `text` 各以上限 4,096 個 UTF-16 碼元計算。合成結果上限 25 MiB。單次服務請求限時兩分鐘。可縮短錄音或文字，並指定服務實際輸出的格式。 |
| 已合成，卻無法附檔 | `attachment.add_files` 需要正在進行的回覆。每個附件上限 8 MiB，一次合計 16 MiB。可以縮短要朗讀的內容，或選擇服務支援的壓縮格式後重新合成。 |

錄音及語言提示會送到 ASR 服務，要朗讀的文字會送到 TTS 服務。附檔完成後，合成音檔仍留在 Core 的工作目錄，依部署端的檔案保留方式管理。[完整操作參考](./core-speech.md) · [開發指南](./core-speech-development.md) · [驗收紀錄](./core-speech-verification.md) · [研究與參考專案](./research/core-speech-tools.md)
