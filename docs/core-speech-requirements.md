# Core 語音工具需求

使用者傳來一段錄音時，Core 代理程式可以取得逐字稿，回答其中的問題，再將回答合成音檔附在當次回覆。只需要逐字稿，或已經有文字要配音時，也可以單獨使用其中一項能力。

| 編號 | 需求 | 可觀察的結果 |
| --- | --- | --- |
| R1 | 管理者可選裝 `speech` Level 2 外掛。轉錄共用 Core 的 `voice.transcription`，明確設定的舊版 `plugins.config.speech.asr` 優先。合成使用 `plugins.config.speech.tts`。 | 兩個 callable 各自依設定出現在 `tools --list`。停用外掛或省略對應設定後，重載會更新目錄。未註冊的 callable 回傳 `unknown_callable`。 |
| R2 | 代理程式能轉錄 Core 可讀的本機音檔，並按需要覆寫語言和辨識提示。 | `speech.transcribe` 接受非空、最大 25 MiB 的一般檔案，回傳 `{ text }`。Core 路徑沿用已設定的模型、服務和提示，直接回傳逐字稿。重載後若舊版 ASR 優先，舊一代 Core 工具不得上傳至新的語音服務。`openai-compatible/` 具名與備援端點均拒絕重新導向，其他供應商沿用 SDK 政策。供應端回傳空字串時可成功回傳空逐字稿。 |
| R3 | 代理程式能指定要朗讀的文字、聲音和格式。相容服務可用 OpenAI Audio Speech 欄位。 | `input` 原樣傳送，`text` 保留去除首尾空白的行為。兩者皆須有非空白文字，傳送的文字上限為 4,096 個 UTF-16 碼元。可指定 `response_format` 或 `format`、聲音名稱或自訂聲音 ID、指示、0.25 至 4 倍語速，以及 `audio` 或 `sse`。選填的模型須符合設定。支援 MP3、WAV、Ogg Opus、AAC、FLAC 和 PCM16。完成後回傳 `{ path, mimeType, bytes }`。 |
| R4 | 語音工具能接上既有的對話附件流程。 | 從 `resource.materialize` 的成功項目取得錄音路徑即可轉錄。代理程式把合成結果的路徑與 MIME type 交給 `attachment.add_files`，由當次回覆所屬的介面交付音檔。Native Web 使用者仍可使用 Core 語音輸入或在瀏覽器朗讀。[附件操作範例](./core-speech.md#speak-and-attach-a-reply) · [Native Web 語音操作](./native-surface.md#core-voice-input) |
| R5 | 語音服務的選擇和憑證由部署者控制，呼叫權限由 Core 判定。選用 Fish 時限用免費的 `s3-pro-free`。 | 受限請求在存取錄音或連線前遭拒。Fish 限受信任且有權的主代理請求或管理者 CLI，並要求明確 WAV、逐次取得傳送該段文字的明確授權和當前免費條款確認。外掛檢查呼叫端的兩項聲明，無法獨立驗證使用者同意。服務呼叫有 120 秒期限。舊版 ASR JSON 上限 1 MiB，Core ASR 逐字稿上限 50,000 個 UTF-16 碼元，合成音訊上限 25 MiB。只有完整且驗證成功的音檔會發布。結構化錯誤保留分類，供應端錯誤本文與金鑰省略。 |
| R6 | 開發者能從原始碼重建外掛，並在 CI 使用本機測試服務驗證可安裝的成品。 | `bun run build:speech` 生成入口檔。外掛部署檔案為 `package.json` 與 `dist/index.js`。Core ASR 使用執行中 Core 提供的解析器與 SDK。CI 的 `test:speech` 涵蓋型別檢查、服務行為及已安裝外掛的呼叫流程。 |

設計文件說明每項需求的實作位置，開發與驗收文件分別列出建置步驟及檢查方式。[軟體設計](./core-speech-design.md) · [開發與建置](./core-speech-development.md) · [需求驗收](./core-speech-verification.md)
