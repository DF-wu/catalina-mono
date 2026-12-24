# Core 語音工具設計

Core 將語音能力做成外部 Level 2 外掛 `speech`。名稱描述兩個工具處理的資料，動詞則說明用途。`speech.transcribe` 把完整錄音轉成文字，`speech.synthesize` 把代理程式選好的文字合成音檔。代理程式掌握何時回答、回答什麼，以及要用文字或語音交付。[需求 R1–R6](./core-speech-requirements.md)

Home Assistant Assist 將語音辨識、意圖處理與語音合成設為獨立階段。Catalina 採用這個分工，把中間的問答交給既有代理程式。轉錄預設沿用 Core 語音服務，合成可接 OpenAI 相容服務或選用 Fish Audio。各專案對模型、聲音與格式的差異見研究紀錄。[Assist 管線](https://contributors.home-assistant.io/core/internals/assist-pipelines/) · [OpenAI 語音 API](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create) · [專案比較與設計依據](./research/core-speech-tools.md)

## 載入與工具目錄（R1）

Core 從 `DATA_DIR/plugins/speech/package.json` 的 `lilac.plugin` 找到已打包的入口。外掛的 `create(context)` 驗證 `pluginConfig`，按已設定的服務建立 callable 對照表。`defineServerTool` 依同一張表產生說明、列出工具及分派呼叫。省略服務會直接省略對應的 callable。設定格式錯誤會使外掛建立失敗，診斷訊息指向設定位置。[外掛入口](../examples/plugins/speech/src/index.ts) · [Level 2 契約](../PLUGIN_AUTHORING.md#entrypoint-contract)

Core 載入或重新載入時會重新執行 `create`。Core 發布新一代工具後，既有呼叫仍可持有舊一代工具。已明確設定的 `plugins.config.speech.asr` 優先，否則依 `voice.transcription.model` 啟用轉錄。Core 路徑在呼叫時透過 `getConfig()` 讀取同一份設定，檢查外掛是否停用、舊版 ASR 是否優先，再解析語音模型。舊一代工具若讀到新的 ASR 覆寫設定，就會在上傳前停止。解析器處理別名、路由、金鑰及提供者提示。舊版 ASR 與 OpenAI 相容 TTS 各自從 `apiKeyEnv` 取得金鑰。TTS 設定取自 `plugins.config.speech.tts`。[外掛生命週期](../PLUGIN_AUTHORING.md#lifecycle) · [Core ASR 實作](../examples/plugins/speech/src/core-asr.ts) · [服務設定](../examples/plugins/speech/src/provider.ts)

## 一個語音回合的資料流（R2–R4）

```mermaid
flowchart LR
    A["對話錄音附件"] --> B["resource.materialize"]
    B -->|成功項目的 path| C["speech.transcribe"]
    F["Core 可讀的錄音檔"] --> C
    C -->|text| D["代理程式產生回答"]
    D -->|要朗讀的文字| E["speech.synthesize"]
    E -->|path、mimeType| G["attachment.add_files"]
    G --> H["當次回覆的附件"]
```

| 步驟 | 呼叫與傳輸 | 結果 |
| --- | --- | --- |
| R2 轉錄 | 輸入為 `{ path, language?, prompt? }`，相對路徑以 Core 已授權的請求工作目錄解析。Core 路徑把錄音位元組交給 SDK，選填欄位覆寫該次提示。舊版 ASR 保留帶檔名的 multipart POST 與 JSON 回應。 | 回傳 `{ text }`。Core 路徑省略額外的逐字稿清理。可辨識的檔頭可用於判定沒有已知副檔名的檔案。 |
| R3 合成 | `input` 與 `response_format` 分別沿用 `text` 與 `format` 作為別名。OpenAI 相容服務接收固定設定的模型，支援聲音、朗讀指示、語速及 `stream_format`。省略覆寫值時使用設定中的聲音和預設 MP3。 | 檢查完整音訊的媒體類型和檔頭。原始 PCM16 檢查是否包含完整取樣。SSE 收齊 delta 與 done 事件後才會處理成品。先在私有暫存目錄寫入 `0600` 的檔案，再原子發布 `speech-<uuid>.<ext>` 並回傳 `{ path, mimeType, bytes }`。 |

讀檔、轉錄解碼及寫檔由 `operations.ts` 負責。檔案開啟後先檢查類型和大小，再有限度地讀取並比對長度，讓過程中長度改變的檔案也會遭拒。合成檔案寫入中斷或取消時，外掛會嘗試移除該次呼叫已取得的檔案。格式名稱、副檔名、MIME 別名和檔頭辨識統一在 `audio-formats.ts`。服務實際能辨識的語言和解碼的音訊仍由部署的模型決定。[轉錄與合成](../examples/plugins/speech/src/operations.ts) · [音訊格式](../examples/plugins/speech/src/audio-formats.ts)

交付附件是獨立操作。輸入端沿用 `resource.materialize` 的請求授權和逐項結果，輸出端在回覆仍有效時把 `paths` 和 `mimeTypes` 交給 `attachment.add_files`。附件工具的上限為每檔 8 MiB、每次合計 16 MiB，所以產生成功的音檔仍可能超過交付上限。交付失敗時可用已產生的檔案再送一次。完成的工作檔由工作區既有的清理政策管理。Native、Discord 與 Telegram 如何呈現附件見操作指南。[資源落地](../apps/core/src/tool-server/tools/resource.ts) · [附件交付](../apps/core/src/tool-server/tools/attachment.ts) · [各介面的交付方式](./core-speech.md#speak-and-attach-a-reply)

## 權限與失敗處理（R5）

Core 查核請求授權、執行者可用的 Level 2 工具，以及伺服器認定的安全模式。受限請求在分派語音工具前遭拒，外掛也檢查呼叫情境的 `safetyMode`。外掛與 Core 在同一程序執行，受信任呼叫可讀取 Core 服務帳號有權讀取的本機路徑。工具參數的嚴格 schema 只接受已列出的欄位。目的網址、模型及金鑰來源由管理者設定。[Core 工具伺服器](../apps/core/src/tool-server/create-tool-server.ts) · [外掛部署權限](../PLUGIN_AUTHORING.md)

`provider.ts` 對明確設定的舊版 ASR 與 OpenAI 相容 TTS 保留 API 前綴，接上固定路徑並拒絕重新導向。這條路徑限制舊版 ASR JSON 為 1 MiB，二進位合成回應為 25 MiB，SSE 傳輸為 50 MiB 且解碼後音訊為 25 MiB。Core ASR 使用 SDK。僅對 `openai-compatible/` 的具名伺服器與環境變數備援端點，外掛以 SDK 的 `fetch` 選項拒絕重新導向，沿用 Core 解析的模型 ID 與提示。OpenRouter、原生供應商 SDK 和 Native 語音輸入的傳輸政策維持不變。Core ASR 回傳文字最多 50,000 個 UTF-16 碼元。外掛合併呼叫端的取消訊號與 120 秒期限。錯誤採用結構化分類，HTTP 診斷可帶狀態碼，供應端錯誤本文省略。[服務傳輸](../examples/plugins/speech/src/provider.ts) · [SSE 驗證](../examples/plugins/speech/src/speech-events.ts)

Fish 選項使用固定位置的管理者 Python 腳本。Core 已驗證且具工具權限的受信任主代理請求可使用，管理者 CLI 也可呼叫。外掛從 Core 提供的請求情境判定身分，並檢查 WAV 格式和兩項逐次聲明。呼叫端須先取得傳送該段文字的明確授權，並確認當前免費條款。外掛無法從這些聲明獨立驗證使用者同意，也不會另行請求核准。腳本須宣告 `s3-pro-free`，金鑰來自服務程序的 `FISH_API_KEY` 環境變數。文字透過標準輸入傳入，WAV 暫存檔受大小限制，逾時或取消會終止子程序。[Fish 轉接實作](../examples/plugins/speech/src/fish.ts)

外掛透過 `Result.ok` 或 `Result.err` 完成一次呼叫。Core 負責將結果編碼為 `{ status: "ok", value }` 或 `{ status: "error", error }`。錯誤含 `kind`、`code`、`message` 與 `retryable`。語音內容經由受設定的供應端與既有附件流程傳遞。[工具回傳契約](../PLUGIN_AUTHORING.md#entrypoint-contract)

## 建置與驗收（R6）

Bun 將入口及依賴打包為單一 ESM 檔案。整合測試把套件清單與該檔案複製到獨立的暫存安裝目錄，用 Core 的外掛載入器與工具 HTTP 路由執行一次轉錄及合成。測試以 Core 簽發的 Native 請求授權執行，ASR 與 TTS 各有本機 HTTP 測試服務。CI 的 `tests` 群組會執行同一個 `test:speech`。建置與逐項驗收步驟見配套文件。[整合測試](../examples/plugins/speech/tests/integration.test.ts) · [CI 測試清單](../scripts/run-gates.ts) · [開發與建置](./core-speech-development.md) · [需求驗收](./core-speech-verification.md)
