# Fork 差異

[English (canonical)](./fork-differences.md) · [繁體中文](./fork-differences.zh-TW.md)

本清單以 2026-12-16 的 [Catalina Mono](https://github.com/DF-wu/catalina-mono) 與
[Lilac Mono](https://github.com/stanley2058/lilac-mono) 為基準。Catalina main
[`bf5014d6`](https://github.com/DF-wu/catalina-mono/commit/bf5014d6253e3f5626bcd3975b64036128dbbea0)
透過 [Catalina #163](https://github.com/DF-wu/catalina-mono/pull/163) 納入 Lilac main
[`c59da0ee`](https://github.com/stanley2058/lilac-mono/commit/c59da0ee362b4896f37f2b65333917327237fda0)。
兩端共 501 個路徑有差異，涵蓋測試、產生的檔案及歷史文件。以下依實際行為整理。
[比較固定版本](https://github.com/stanley2058/lilac-mono/compare/c59da0ee362b4896f37f2b65333917327237fda0...DF-wu:catalina-mono:bf5014d6253e3f5626bcd3975b64036128dbbea0)。

固定版本之後，[Catalina #168](https://github.com/DF-wu/catalina-mono/pull/168) 同步至 Lilac `5ab58c15`，
納入[入口權限強化與 Clerk 裝置工作階段](../MIGRATIONS.md#tool-server-login-and-review-hardening)。
資料庫版本 8 同時保留 Discord 鏡像討論串的預留紀錄與網頁工作階段。Discord 仍只允許讀取已發佈的訊息，
不開放跨平台轉送控制；讀取 Telegram 對話記憶時會再次檢查聊天室權限。上游 Rust 分析器會檢查經過包裝的
Result 處理函式，並區分重新賦值前後的結果，保留原有 CI 檢查。

[Catalina #171](https://github.com/DF-wu/catalina-mono/pull/171) 同步至 Lilac `331e3f1f`。
Core 啟動時必須載入上游的 [Rust 工作流程解析器](../DEVELOPMENT.md#workflow-parser)。Catalina 會用設定的容器帳號驗證載入結果。
上游以 Rust 分析器取代 TypeScript 語法外掛。Catalina 直接採用上游的[重複條件規則](../scripts/architecture/native/src/syntax/branches.rs)，
不移植 [#119](https://github.com/DF-wu/catalina-mono/pull/119) 的防誤報邏輯。當 `var` 初始化改寫既有變數、getter 回傳不同值、
解構綁定遮蔽外層常數，或隱式型別轉換改變結果時，分析器仍可能誤判重複條件為多餘。

[Catalina #174](https://github.com/DF-wu/catalina-mono/pull/174) 同步至 Lilac `a2bf4331`
（[Lilac #42](https://github.com/stanley2058/lilac-mono/pull/42)），上游已收錄
[#170](https://github.com/DF-wu/catalina-mono/pull/170) 與 [#172](https://github.com/DF-wu/catalina-mono/pull/172)
的分頁 Native 對話紀錄連結修復。當時共用的 runtime、store、surface store 與 manifest 程式碼與上游一致。

## 上游同步 176

[Catalina #176](https://github.com/DF-wu/catalina-mono/pull/176) 以 Lilac
[`0f1f084e`](https://github.com/stanley2058/lilac-mono/commit/0f1f084efb0476f4aa864b575e783a41a03fc797)
為準。最初的快照為 `112bfdff`，本次納入 `5cd03cfb` 之後的 44 個提交。
保留 Catalina 的前版相容性基準、[#177](https://github.com/DF-wu/catalina-mono/pull/177) 的授權聲明、
映像識別與 [#179](https://github.com/DF-wu/catalina-mono/pull/179) 的審查快照規則。

- Heartbeat 可列出已設定的 SSH 主機並執行固定的診斷腳本。探測時可能上傳並啟動 `lilac-remote`。
  允許清單不含 `ssh.exec` 與 `ssh.upload`。移除 `glob` 與 `fuzzy_search` 後改用 Bash 尋找檔案。
- 本機與 SSH 指令、檔案操作在每台主機共用一個 Lilac runner 工作階段，移除 shell 備援。
  Catalina 在 Rust runner 保留位元組讀取上限，映像測試則以設定的帳號執行指令。
  啟動時若缺少 runner，須有本次識別碼才會重試一次。指令結束碼 127 不會重複執行指令。
  [升級注意事項](../MIGRATIONS.md#commands-and-files-through-one-runner-session)
- Redis 沿用上游的關閉流程。同時停止訂閱及關閉匯流排時，群組只銷毀一次。
- Context 可只用主題搜尋。Discord 討論串可顯示允許頻道中的開頭訊息，仍拒絕以單則訊息讀取內部對話紀錄。
  Heartbeat 和其子代理即使沒有已驗證的使用者，仍可列出設定中 Native 擁有者的討論串與子代理執行紀錄。
- Rust 沿用上游的檔名比對規則，`[!.]*` 可比對到 `.env`，包括大括號內的模式。
  Catalina 在 [runner 測試](../apps/remote-runner/src/files/glob_match.rs) 保留回歸案例。
- 媒體重試、歷史壓縮與 HTTP 413 復原沿用上游。重試時可能略過附件，原始附件保留在對話中。
- Native 沿用上游的[佇列復原機制](https://github.com/stanley2058/lilac-mono/commit/6792d7454be03b1def901a545826da8bd03a6614)，
  啟動與投遞時核對紀錄連結。保留收據及附件讀取失敗測試、Send Now 順序、復原草稿、回覆用量、
  回滾資訊和 Discord 錄製。Web 整合上游閱讀位置與分頁修正，並保留[觸控提問導覽](./native-surface.md#conversation-behavior)。
- 內容完全相同的 schema 共用檔案。展開後與 Catalina 前版逐位元組相同。[升級注意事項](../MIGRATIONS.md#upstream-sync-176)

## 上游同步 189

[Catalina #189](https://github.com/DF-wu/catalina-mono/pull/189) 整合 Catalina `3a72dd38` 與 Lilac `27f4706a`。
前文保留各版本的歷史紀錄。Core 採用上游啟動與復原流程、排程權限、工作流程操作、持久化本機登入、
檔案快照與[模型目錄更新](./core-config.md#model-capability-overrides)。受信任的對話共用心跳工作階段。
升級前請檢查[權限及切換風險](../MIGRATIONS.md#upstream-sync-189)。

[Send Now](./native-surface.md#send-now) 將選取的排隊訊息送入目前執行中的回合，保留草稿與其餘訊息順序。
T3 服務作業不再受十次喚醒上限限制。停止後須等使用者再次輸入。選用的工作流程監看會保持原本的請求，
需要在 Labs 啟用 Workflows。

## Subagent 自動引導訊息

自動與強制引導均採上游作法。子代理未讀取的已接受訊息會以投遞識別碼建立後續執行，
不受一般容量上限限制。無法啟動時會記錄失敗。舊版 UUIDv7、獨立註冊收據與取消檢查已退役。
[升級說明](../MIGRATIONS.md#automatic-subagent-steer-recovery) · [派送器](../packages/workflow/src/workflow-subagent-dispatcher.ts)

## 路線圖摘要

- **上游 PR** · 本 fork 在快照基準內有 8 個已合併（快照後另增 [#42](https://github.com/stanley2058/lilac-mono/pull/42)）、4 個未合併即關閉、0 個仍開啟。[已查證的 PR 紀錄](#上游貢獻)
- **先前列為上游提案候選** · 來源 session 權限與 OpenAI `web.search`。截至本次盤點，兩項都尚未提交，仍供評估。
- **待討論的維護取捨** · Issue #141 記錄 worker 主動探測與 watchdog 被動快照的取捨，包括 isolate 識別、未回應輪數、快照時效與健康端點延遲。也討論如何調整 Discord 鏡像程式碼的歸屬，同時保留提交、預留及重啟行為。政策議題包括 Telegram outbox 撤權後的行為、Discord 跨 surface 讀取、provider 的結束原因與媒體拒絕處理。其他議題包括具名 provider 的憑證診斷，以及將 fork 回歸測試移出反覆衝突的路徑。[Issue #141](https://github.com/DF-wu/catalina-mono/issues/141)

## 現行產品差異

Send Now 條目納入固定版本之後的 [Catalina #165](https://github.com/DF-wu/catalina-mono/pull/165)。

| 領域 | Catalina 的差異 | 維護考量與依據 |
| --- | --- | --- |
| Telegram | 選用的 bot 支援私訊、群組及論壇主題，提供串流 HTML 回覆、媒體、取消、表情反應、指令別名、workflow 卡片與回覆等待，以及受允許清單限制的跨 surface 回憶。 | 維護時一併確認收件、workflow 目標重新驗證與記憶過濾。僅支援 long polling。本機索引收錄 bot 看過或送出的訊息，每個聊天或主題是一個 thread，附件以中繼資料呈現。[操作指南](./telegram-surface.md) · [與 Discord 的功能落差](./telegram-feature-parity.md) |
| Native 觸控導覽 | 點對話標題列的清單圖示，即可選取提問並跳回該處。私訊也會逐筆列出提問。 | 保留桌面版左側導覽列與私訊分組預覽。[對話控制](./native-surface.md#conversation-behavior) · [Catalina #185](https://github.com/DF-wu/catalina-mono/pull/185) |
| Native 排隊草稿與傳送控制 | **Return to draft** 可撤回自己的合格排隊訊息，復原文字、指令及行內或獨立附件。Catalina 在傳送鍵旁提供桌面與觸控都能開啟的 **Send options** 下拉按鈕。先為當前草稿選擇 **Steer** 或 **Queue follow-up**，再按傳送鍵。可中斷時，選單也提供 **Interrupt run**。Lilac 依執行狀態決定單一傳送鍵的動作，一般後續訊息用 Ctrl/Cmd 排隊。**Send Now** 可用一則符合條件的排隊訊息引導進行中的執行，保留其他排隊訊息及草稿。 | 撤回需要可寫的瀏覽器儲存空間與空白的一般草稿。Core 的持久收據與瀏覽器儲存支援跨分頁重試。編輯器重掛載時，Catalina 會復原相符草稿的選取範圍。[對話控制](./native-surface.md#conversation-behavior) · [Send Now](./native-surface.md#send-now) · [Catalina #157](https://github.com/DF-wu/catalina-mono/pull/157) · [#161](https://github.com/DF-wu/catalina-mono/pull/161) · [#165](https://github.com/DF-wu/catalina-mono/pull/165) |
| Native 回覆用量 | Web 依帳號偏好顯示每則回覆的輸入、輸出及提示快取 token、經過時間與首段文字時間。復原或模型 fallback 後可能只有部分數據。 | Core 與客戶端一併更新，以支援選用的終止與 replay 欄位。既有回覆保留原紀錄。[回覆 token 用量](./native-surface.md#reply-token-usage) · [Catalina #148](https://github.com/DF-wu/catalina-mono/pull/148) |
| Native 朗讀 | Web 透過 OpenAI-compatible 語音端點朗讀選取的訊息。長訊息會盡量先播放首句或首行，並預取下一段。PCM 串流依各回應的取樣率播放，緩衝可隨資料到達速度調整。 | 朗讀與 Core 語音麥克風各自運作。在裝置上啟用，讓服務允許 Native 網頁來源，選用金鑰只留在分頁記憶體。[朗讀](./native-surface.md#read-aloud) · [Catalina #159](https://github.com/DF-wu/catalina-mono/pull/159) · [#160](https://github.com/DF-wu/catalina-mono/pull/160) |
| [T3 Code 完成通知](../examples/plugins/t3-completion/README.md) | Docker 映像檔預設啟用此 Level 1 外掛。設定 `t3code` MCP 後，可用 `service` 等候執行緒及其委派的子任務完成，也可選用 `await` 等候整個 T3 工作流程，不消耗閒置喚醒次數。 | 僅限來自 Native 或 Discord 且受信任的主代理請求。若等候工作標示為 `lost`，請使用原始回執重新掛接。 |
| Core 語音與自訂媒體外掛 | 選用的外部 Level 2 範例。`speech.transcribe` 可共用 Core 語音轉錄設定，`speech.synthesize` 使用外掛自己的合成設定。自訂媒體範例支援 OpenAI-compatible 圖像與相容 new-api 的影片操作。 | 手動安裝後，在受信任的 Core 請求中使用。[Core 語音](./core-speech.zh-TW.md) · [自訂媒體](../examples/plugins/custom-media/README.md) |
| 圖像生成 | 設定 `OPENAI_COMPATIBLE_BASE_URL` 後，上游 `generate.image` script runner 會提供 `providers.openaiCompatible`。範例涵蓋模型清單、生成、URL 或 base64 結果，以及 multipart 編輯。 | 讓 provider 和範例跟上共用 runner。失敗由選定端點回報，執行 script 需要受信任的權限。[OpenAI-compatible 圖像 provider](./generate-image-openai-compatible.md) |
| OpenAI 網頁搜尋 | Core config v2/v3 的 `tools.web.extract.providers` 可選 `openai`。`web.search` 使用 Responses `web_search`，先回傳引用，再列出未引用的檢索來源。`tools.web.openai` 可指定模型及搜尋範圍，也支援具名相容端點。 | 每次 OpenAI 嘗試限時 30 秒。日期條件由提示詞傳給模型。`web.extract` 略過這個僅供搜尋的 provider。[設定與 fallback](./web-search-openai.md) |
| Native 錄製至 Discord | 選用的 webhook 記錄已提交的使用者訊息、可見的助理文字及已就緒附件。Threaded 模式為每個 Native 對話分配 Discord 子討論串。 | 啟用後採盡力投遞。檢查路由、編輯與回滾同步時，應一併驗證。[錄製設定與保證](./native-discord-mirror.md) |
| 品牌與映像交付 | Catalina Web/PWA 品牌與 repository 連結。Variant workflow 驗證並發布 Catalina、Claudia 的 GHCR variant 和 SHA tags，Core 的 `latest` 指向 Catalina。映像包含 `rsync`，安裝程式為選定的執行帳號準備資料。 | 兩個映像都用 UID/GID 3000，帳號與家目錄各自獨立。發布時驗證候選 SHA，推送 tags 前確認 main 未前進。CI 驗證三種帳號映像，依 tag 發行時也會執行可重用的 CI。[改名相容性](./catalina-mono.md) · [安裝與映像](./installation.md#release-and-image-overrides) · [建置 workflow](../.github/workflows/build-image.yml) |
| 上游整合 | 每六小時檢查。候選合併通過 CI 且 main 仍在原版本時，才推進 main 並觸發映像發布。Git 衝突會開審查 PR，附 Claude 唯讀分析並請 `Catalina-df` 審查。 | 檢查失敗會暫停發布，衝突由人員處理。CI 強制執行嚴格的 footprint 檢查與 fork 外掛測試。[同步指南](./upstream-sync.md) · [CI](../.github/workflows/ci.yml) · [Code review](../DEVELOPMENT.md#code-review) · [審查設定](../.coderabbit.yaml) |

## 保留的修正與整合行為

在無法懸停的裝置上，Native Web 將結案、取消結案和捨棄草稿移到顯示對話標題的操作選單。
同步[對話側欄](./native-surface.md#conversation-behavior)時，請保留觸控拖曳排序，以及在觸控和桌面上復原結案時回到原本位置的功能。

[Catalina #174](https://github.com/DF-wu/catalina-mono/pull/174) 的分頁修復已由上游取代。
[Native runtime](../packages/surface-native/src/runtime.ts) 在啟動時連結延後傳送的訊息，並在投遞與輸出變更時核對個別請求。
[復原方式與成本](./native-surface.md#persistence-and-rollback)

| 領域 | 固定版本間的行為差異 | 依據或維護檢查 |
| --- | --- | --- |
| Native checkpoint 回滾 | 從 SQLite 與客戶端 replay 移除失序且應捨棄的文字，重新排列片段索引，保留存續訊息的表情反應和替換文字。同步已追蹤的 Discord 副本，並在長度預算內補上回滾後露出的文字。截斷時以 Unicode 碼位為界。 | 更新共用文字合併或 replay 時，保留復原與鏡像回歸測試。[復原](./native-surface.md#persistence-and-rollback) · [降版](../MIGRATIONS.md#native-output-recovery-frontier) · [Catalina #163](https://github.com/DF-wu/catalina-mono/pull/163) |
| Native 快取 | [第 5 版投影](../MIGRATIONS.md#cached-threads-in-the-browser) 將對話快取與舊版 Catalina 分頁的寫入分開。草稿、獨立附件與撤回收據沿用原本的鍵。 | [快取](../apps/web/src/cache.ts) · [測試](../apps/web/tests/cache.test.ts) |
| Native Web 載入驗證資訊 | Root 訂閱客戶端時，若客戶端已上線，Catalina 會直接載入驗證資訊。即使上線事件早於訂閱，帳號控制仍可載入。後續收到上線事件也會觸發載入。 | 一併確認掛載時已上線與重新連線兩條路徑。[Web 進入點](../apps/web/src/main.tsx) · [驗證資訊載入](../apps/web/src/auth-info.ts) |
| Surface relay 切換回覆目標 | 在 commentary 階段切換輸出串流時，Catalina 會記住後續最終回答可能以階段分隔符開頭。Reducer 會追蹤此分隔符，並在新串流的最終回答中去除。 | 同步 relay 變更時，一併驗證 commentary、切換回覆目標與最終輸出。[Bus relay](../apps/core/src/surface/bridge/subscribe-from-bus.ts) · [Relay reducer](../apps/core/src/surface/bridge/relay-output-reducer.ts) |
| 媒體輸入 | Native 摘要從二進位附件的檔名辨識 HEIF，Discord 摘要會轉換 HEIF。 | [HEIF 指南](./native-surface.md#heif-attachments) |
| OpenAI 提示詞快取 | 使用 SSE 時，`openai/` Responses 模型別名可指定快取至少保留 12 小時。省略期限就沿用供應商的預設值。 | 更新 OpenAI SDK 時，請確認[決策模型轉接器](../packages/utils/openai-decision-model.ts)仍與已安裝的 `ai` 版本相容。[設定與寫入費用](./core-config.md#openai-prompt-cache-lifetime) |
| Agent 與相容 provider | 遇到 `other` 等非標準停止原因仍執行已解析的本機工具呼叫，並記錄 provider 回報的用量。 | [Adapter](../packages/agent/adapters/ai-sdk/adapter.ts) |
| 來源 session 權限與 Orchestrate 路由 | 有範圍限制的工具採用請求發起者的 session。使用 `context` 讀取、列出及搜尋對話。傳送與中斷 thread 使用該 run 自己的 surface。Native run 有已連結的 Discord 帳號時，可讀取、列出及搜尋 Discord 內容。Discord 讀取只回傳頻道內已發送的訊息，並拒絕以單則訊息為目標的 transcript 讀取。Catalina 省略 Lilac 讓 Discord agent 經 relay 讀取 Native 的路徑。 | 整合上游時，逐項確認操作的呼叫端與允許的 surface。[工具權限](../apps/core/src/tool-server/request-control-authority.ts) · [Discord 讀取](../packages/surface-discord/src/discord-thread-control.ts) · [Orchestrate](../apps/core/src/tools/orchestrate.ts) |
| 投遞與重試 | Native Send Now 共用投遞流程。目標執行結束後，未送出的訊息會回到原本的排隊位置。後續回合會等待 Send Now 投遞結果。目前的 subagent 行為請參閱[自動引導訊息](#subagent-自動引導訊息)。 | [Send Now](./native-surface.md#send-now) · [投遞](../packages/request-delivery/src/coordinator.ts) |
| GitHub 發布與替換 | Issue 與 review 提示詞說明系統會自動發布最終回覆，並要求自行發布或成功執行 `gh pr review` 後回傳 `NO_REPLY`。替換提示詞持久化後，尚未完成的中斷仍可在重送時重試。 | 發布指引取決於模型是否遵循。保留未完成中斷的重送測試。[Webhook](../packages/surface-github/src/webhook/github-webhook-server.ts) · [持久投遞測試](../packages/surface-github/tests/github-webhook-durable-delivery.test.ts) |
| Native HTML 預覽 | 共用的單檔預覽在 Catalina 有本機擷取檢查，並使用產生該檔案的 session 暫存路徑。Visualize helper 解碼本機路徑的跳脫字元，並拒絕 `<base href>`。 | 同步預覽功能時比對檔案存取與資產內嵌。[預覽擷取](../packages/surface-native/src/resources-live.ts) · [Visualize skill](../packages/utils/builtin-skills/visualize/SKILL.md) |
| SSH 與檔案系統 | Catalina 保留位元組讀取上限修正。SSH 執行與工作目錄沿用上游。 | [SSH 執行](../packages/execution/src/ssh/ssh-exec.ts) · [Runner 位元組讀取](../apps/remote-runner/src/files/read.rs) |
| 建置與相容性工具 | [升級測試](../DEVELOPMENT.md#end-to-end-agent-scenarios) 即使使用快取也會重新建置所選 Catalina 前版的原生相依元件。遠端 runner 的 macOS 交叉建置在 Cargo 快取中重用穩定的 Zig linker 路徑。前一版協定的 schema 匯出會先暫存檔案，再取代基準。 | 更新發行工具時確認快取重用與匯出失敗的行為。[Runner 建置](../scripts/build-remote-runner.ts) · [Schema 匯出程式](../apps/core/scripts/generate-client-protocol-compat.ts) |
| Core 診斷與錯誤處理 | Worker 探針在記憶體事件加入各 isolate heap 計數，定期取樣包含 RSS 與峰值。Catalina 採用上游啟動流程，並在 Bash 輸出清理期間保留延後拋出的 Panic。 | 沿用上游 watchdog 重啟策略，更新 runtime 時確認 worker 回應及錯誤保留。[記憶體診斷](./docker-deployment.md#core-memory-diagnostics) · [啟動](../apps/core/src/runtime/main.ts) · [輸出清理](../packages/execution/src/bash-output-sanitizer.ts) |

## 上游貢獻

透過 GitHub 分頁檢查上游 `state=all` 的 34 個 PR，涵蓋所有作者與來源 repository。其中 12 個屬於本 fork 的貢獻紀錄，全由 `DF-wu` 從 `DF-wu/catalina-mono`（原 `DF-wu/lilac-mono`）提出。以下日期採 GitHub 的 UTC 合併或關閉日期。所有連結的合併 SHA 均為兩個固定 main 版本的祖先。[上游 PR 清單](https://github.com/stanley2058/lilac-mono/pulls?q=is%3Apr)。

### 已被上游接收的貢獻

| 上游 PR | 合併日期（UTC） | 接收範圍 | 固定版本的現況 |
| --- | --- | --- | --- |
| [#1](https://github.com/stanley2058/lilac-mono/pull/1) | 2026-02-19 · [`bd78042d`](https://github.com/stanley2058/lilac-mono/commit/bd78042d4de8856c369a849f0b3b2b198e14f909) | 可插拔的網頁搜尋 provider 層與 Exa 支援，包含設定選擇、結果正規化與測試、`EXA_API_KEY` 和選用的 `EXA_API_BASE_URL`。 | 共用 Exa，Catalina 的 Responses 搜尋另有實作。 |
| [#4](https://github.com/stanley2058/lilac-mono/pull/4) | 2026-02-20 · [`957a9248`](https://github.com/stanley2058/lilac-mono/commit/957a9248e03151d32e5a1f3962481577ef131e3d) | 讓 Tavily provider 使用 `TAVILY_API_BASE_URL`。 | 共用。 |
| [#5](https://github.com/stanley2058/lilac-mono/pull/5) | 2026-02-21 · [`43212721`](https://github.com/stanley2058/lilac-mono/commit/43212721fc83046937009697b547f8e12def0225) | 在範例環境變數及文件說明 Tavily 設定，並去除 Tavily、Exa 自訂 base URL 的首尾空白及正規化。 | 共用。 |
| [#13](https://github.com/stanley2058/lilac-mono/pull/13) | 2026-06-08 · [`5688a065`](https://github.com/stanley2058/lilac-mono/commit/5688a065acc4046899dbc9c9499bf12388eb2618) | 標記 agent 發出的 GitHub 留言，收緊 issue 留言的觸發解析，避免自行觸發迴圈。 | 共用。最終發布提示詞是另一項 Catalina 補丁。 |
| [#35](https://github.com/stanley2058/lilac-mono/pull/35) | 2026-10-05 · [`9e5da1a5`](https://github.com/stanley2058/lilac-mono/commit/9e5da1a5568ff5d0ef7fc2b574cd6de5b367fd92) | 回覆與 workflow 進度的 `In reply to` 連結採設定的 GitHub host，指向 issue/PR 內文或留言錨點。 | 共用，包含 GHES host 處理。源自 Catalina [#49](https://github.com/DF-wu/catalina-mono/pull/49) 及 [#78](https://github.com/DF-wu/catalina-mono/pull/78)。[Permalink 規範](./github-reply-permalinks.md) |
| [#36](https://github.com/stanley2058/lilac-mono/pull/36) | 2026-11-11 · [`7b2f0abc`](https://github.com/stanley2058/lilac-mono/commit/7b2f0abcbe7e03d7ef311415b7e634875abca8d6) | 為 webhook 投遞產生具命名空間的穩定 UUIDv8。發布時正規化舊的 workflow 取消識別碼，保留原儲存 key 供完成處理。包含持久 bus 測試。 | 共用 UUID 邏輯。替換時的中斷重試是 Catalina 後續的獨立補丁。[相容性](../MIGRATIONS.md#uuid-request-delivery-identities) |
| [#39](https://github.com/stanley2058/lilac-mono/pull/39) | 2026-12-08 · [`5dd1d368`](https://github.com/stanley2058/lilac-mono/commit/5dd1d368caba7d08dfeafa8270e0093747a0062a) | Safari 以 Enter 確認 IME 組字時比較編輯器的連續值，使刪除再插入後仍保留草稿。 | 兩端的修正相同。Catalina 保留 [#155](https://github.com/DF-wu/catalina-mono/pull/155) 與 [#156](https://github.com/DF-wu/catalina-mono/pull/156) 的交易回歸測試與整合證據。選取範圍復原另有實作。[Safari 診斷](./safari-ime-draft-loss.md) |
| [#40](https://github.com/stanley2058/lilac-mono/pull/40) | 2026-12-15 · [`4f231c6f`](https://github.com/stanley2058/lilac-mono/commit/4f231c6fe550696693b13bafe7a5cc7f093f431e) | Turn 內與獨立的訊息紀錄共用片段數無上限的儲存解碼器，包含 130 片段的啟動回歸測試。Replay 傳輸每頁每則訊息仍以 128 片段為限。 | 兩端解碼器相同。Catalina [#162](https://github.com/DF-wu/catalina-mono/pull/162) 先提供修正，[#163](https://github.com/DF-wu/catalina-mono/pull/163) 改採共用版本。回滾投影與 Discord 副本同步仍是 Catalina 的獨立改動。 |
| [#42](https://github.com/stanley2058/lilac-mono/pull/42) | 2026-12-23 · [`a2bf4331`](https://github.com/stanley2058/lilac-mono/commit/a2bf433196bdc955b01b3a8a453c5b5a20e76f1e) | 分頁讓出事件迴圈的 Native 對話紀錄連結修復、單回合串流解碼、歸屬驗證、健康傳送與回覆的索引查詢，以及跨頁 checkpoint 保護。 | 快照後。兩端正式程式碼已透過 Catalina [#170](https://github.com/DF-wu/catalina-mono/pull/170)、[#172](https://github.com/DF-wu/catalina-mono/pull/172) 與 [#174](https://github.com/DF-wu/catalina-mono/pull/174) 達成一致。Catalina 另保留索引走訪次數、傳送群組不符、確認關閉停止及游標後方遲到回覆回歸測試。 |

### 未合併即關閉

| 上游 PR | 關閉日期（UTC） | 結果 |
| --- | --- | --- |
| [#6](https://github.com/stanley2058/lilac-mono/pull/6) | 2026-03-30 | 誤開的 README 改寫。 |
| [#14](https://github.com/stanley2058/lilac-mono/pull/14) | 2026-06-15 | 誤開的 Discord 純文字預覽統計草稿。維護者說明統計會當成助理文字再次讀入。Catalina 已移除補丁。 |
| [#15](https://github.com/stanley2058/lilac-mono/pull/15) | 2026-07-12 | 結構化自訂圖像 provider，後由上游獨立開發的 [script runner](https://github.com/stanley2058/lilac-mono/commit/05115838) 取代。Catalina 的 gateway 擴充改用此 runner。 |
| [#22](https://github.com/stanley2058/lilac-mono/pull/22) | 2026-07-30 | 固定 host 的 GitHub 回覆留言連結，後改為支援設定 host 的 [#35](https://github.com/stanley2058/lilac-mono/pull/35)。 |

## 共用行為與已退役方案

- **繼承上游。** Core、Discord、GitHub、workflow 及外掛的基礎架構來自 Lilac。十二月同步納入 Core 語音輸入（逐字稿、錄音或兩者）、精簡傳送鍵、程式碼區塊語言選擇、搜尋結果跳至訊息、HEIF 預覽、回覆鏈圖像、每小時模型目錄更新、已安裝的佈景與有上限的串流文字片段。TUI 與引用預覽會原樣接合相鄰文字片段。Native 搜尋來自上游，Catalina 另保留隔離、訊息序號及分頁的測試。Rust SSH runner、結構化 Core/MCP 設定、具名相容伺服器、heartbeat 及遙測預設值也來自上游。
  [Catalina #145](https://github.com/DF-wu/catalina-mono/pull/145) · [#161](https://github.com/DF-wu/catalina-mono/pull/161) · [#163](https://github.com/DF-wu/catalina-mono/pull/163) · [語音模式](./native-surface.md#core-voice-input)
- **各自實作後收斂。** Catalina 的長文字貼上補丁 [#146](https://github.com/DF-wu/catalina-mono/pull/146)
  已收斂到[上游實作](https://github.com/stanley2058/lilac-mono/commit/9c2d5a57)。一般文字貼上達 32 KiB，或會超過行內草稿上限時，兩邊都改為附件。Catalina 舊有的貼上門檻偏好已退役，另保留返回草稿的附件處理。兩邊在比較升級前後的 snapshot 時，也都會載入延後讀取的 activity 文字。這來自
  [上游獨立的測試修正](https://github.com/stanley2058/lilac-mono/commit/20dda780)，在 Safari PR #39 之外。
- **已取代或退役。** 上游的 Core 麥克風取代 Catalina 瀏覽器聽寫，舊的 ASR 端點、語言、金鑰設定與快捷鍵一併退役。瀏覽器朗讀仍可使用。Script runner 取代舊的結構化圖像 provider 設定。歷史上的 Architecture Atlas、smart-search、Discord 工作中指示預設值與純文字預覽統計補丁，以及空回覆設定，均已退役。
  [Catalina #164](https://github.com/DF-wu/catalina-mono/pull/164) · [語音遷移](../MIGRATIONS.md#voice-input) · [圖像遷移](../MIGRATIONS.md#image-generation-script-interface)

## Fork 程式碼配置

可行時將 fork 行為集中在自有模組。Core 路徑以 `apps/core/src` 為起點，完整 repository 路徑除外。[上游 footprint 允許清單](../scripts/fork/upstream-footprint.txt) 記錄每個修改的上游路徑為何需要保留，也包含僅有測試的變更。

| 功能 | Fork 自有模組 | 共用路徑的整合 |
| --- | --- | --- |
| Telegram surface | `surface/telegram/` 負責 adapter、polling、outbox、呈現、儲存與協定。路由分在 `telegram-request-router.ts`、`telegram-request-router-composition.ts` 與 `telegram-request-router-publish.ts`。`telegram-surface-runtime.ts` 解析 adapter、監督收件、處理設定重載與 workflow 目標授權。 | `runtime/create-core-runtime.ts` 與 `compose-builtin-surface-runtimes.ts` 負責註冊及啟動順序。`surface/types.ts`、`builtin-surface-protocols.ts`、`bridge/request-ids.ts` 與 `surface/adapter.ts` 提供平台及附件規範。路由共用 Discord 的 gate 與指令處理函式，並使用 `formatSurfaceMetadataLine`。Relay 與 transcript store 傳遞含平台的參照。Workflow engine、waits、operation policy、progress projector 與 view、trigger scheduler 及 durable store 處理 Telegram 目標與重新驗證。 |
| Telegram 對話記憶 | `telegram-conversation-source.ts` 從 `telegram-surface.db` 投影 SQL views、訊息紀錄與附件中繼資料。`telegram-surface-runtime.ts` 提供來源並載入附件。 | `conversation/thread-store.ts` 管理來源聯集與允許清單過濾。`thread-service.ts`、搜尋與摘要 worker 及其協定，以及 `thread-worker.ts` 傳遞投影。Core 接入來源與 bot 名稱。`bus-agent-runner.ts` 標示召回的 Telegram 內容，`conversation-thread.ts` 提供篩選，`TOOLS.md` 說明 Telegram 連結。 |
| Telegram 設定與指令別名 | `packages/utils/core-config/telegram-surface.ts` 定義型別、預設值與 schema。`telegram-runtime.ts` 解析 token 和資料庫路徑。`packages/utils/custom-commands-menu.ts` 解析別名，`apps/core/src/custom-commands/menu-aliases.ts` 分配別名。 | `core-config/types.ts`、`v1.ts`、`v2.ts` 及 `core-config.ts` 接入 surface 欄位、版本處理與匯出。`custom-commands/manager.ts` 管理別名索引，`packages/utils/index.ts` 匯出共用函式。 |
| Native 觸控導覽 | `apps/web/src/components/PromptJump.tsx` 顯示觸控清單，`prompt-page.ts` 控制每頁筆數。 | `TimelineRail.tsx` 共用對話大綱與預覽，`Timeline.tsx` 讓兩種介面沿用同一套跳轉邏輯。 |
| Native 排隊草稿與快取 | `apps/web/src/components/chat-draft.tsx` 復原文字與附件並保留指令意圖。 | `Chat.tsx`、`QueuedMessage.tsx`、`Composer.tsx` 及其編輯器與 Markdown codec 負責介面及附件轉換。`draft-store.ts` 追蹤進行中的操作。`cache.ts` 管理 IndexedDB 淘汰順序與跨分頁撤回紀錄。`packages/client-protocol/src/rpc.ts` 定義 `runs.withdrawQueued`。Native 的 `rpc.ts` 與 `rpc-services.ts` 將呼叫交給 `store.ts`，由它管理原子撤回及重試收據，也由它鎖定 Send Now 要處理的排隊訊息。`execution.ts` 沿用既有的 steer 投遞流程。[Native 佇列 RPC](./native-surface.md#send-now-rpc) |
| Native 回覆用量 | `packages/agent/reported-model-usage.ts` 正規化回報的計數。`bus-agent-runner/native-turn-usage.ts` 彙總數據。`apps/web/src/components/TokenUsage.tsx` 顯示回覆用量。 | AI SDK、OpenAI Responses 與 Claude SDK adapter 透過 `agent-adapter.ts` 及 agent executor 傳遞用量。`bus-agent-runner.ts` 將它附在 Native 終止事件。`packages/event-bus/native-output.ts`、Native 的 `output.ts` 與 `output-projection.ts`，以及 `packages/client-protocol/src/replay.ts` 將它傳至客戶端。Web 偏好與 `TimelineTurn.tsx` 控制顯示。 |
| Native 朗讀與語音外掛 | `apps/web/src/speech.ts`、`speech-text.ts` 與 `speech-pcm*.ts` 負責語音請求、分段與播放。`ReadAloud.tsx` 和 `SpeechSettings.tsx` 提供控制介面。`examples/plugins/speech` 及 `examples/plugins/custom-media` 各自管理 callable 與服務設定。 | Chat 管理播放期間，偏好設定儲存帳號層級的選項。既有 Level 2 外掛載入器註冊語音工具。外掛使用 `resource.materialize` 與 `attachment.add_files`。 |
| Native 回滾與 Discord 錄製 | `surface/native/discord-mirror*.ts` 負責提交觀察、webhook 投遞、子討論串路由、附件選擇與復原後同步。 | Native 的 `runtime.ts` 啟用鏡像。`output-projection.ts` 追蹤片段來源並在回滾時重新排列保留的片段。`store.ts` 提交投影與 replay，並管理鏡像預留紀錄。`adapter.ts` 與 `store-surface.ts` 將編輯及表情反應帶入投影。`store-review.test.ts` 及投影與鏡像測試涵蓋復原。`codec.ts` 的儲存訊息解碼器已與上游共用。 |
| Native 連線與 relay 修正 | — | `apps/web/src/main.tsx` 為已上線的客戶端觸發驗證資訊載入。`surface/bridge/subscribe-from-bus.ts` 將 commentary 邊界傳至下一條輸出串流，共用的 `relay-output-reducer.ts` 追蹤分隔符。 |
| HEIF 模型輸入 | `apps/core/src/resource/heif-model-image.ts` 負責 Discord 摘要轉換與檔名辨識。 | `conversation/thread-service.ts` 為 Discord 摘要套用轉換。Native 的 `conversation-attachments.ts` 從二進位上傳檔名辨識 HEIF，並使用共用的預覽轉換。 |
| OpenAI 網頁搜尋與設定 | `tool-server/tools/web-search/openai-web-search-provider.ts` 負責 Responses 請求及引用投影。`openai-web-search-model.ts` 解析端點。`packages/utils/core-config/openai-web-search.ts` 定義 provider 與調整選項的 schema。 | `tools/web-search.ts` 匯出 provider。`default-web-search-providers.ts`、`resolve-provider.ts` 與 `types.ts` 處理註冊、錯誤及 provider ID。`tools/web.ts` 與 `web/provider-page-extraction.ts` 處理環境及僅搜尋的路由。Core config 的 `types.ts`、`v2.ts` 接入 schema，Web 設定產生器也納入舊版別名。 |
| 相容端點的圖像生成 | `tool-server/tools/image-script-openai-compatible.ts` 負責圖像 script provider。 | 圖像生成 skill 提供範例。媒體處理沿用上游。 |
| 來源 session 權限與 Orchestrate | — | `tool-server/create-tool-server.ts`、`request-control-authority.ts`、`tools/surface.ts`、`tools/bash-impl.ts`、`apps/tool-bridge/client.ts` 與 `packages/plugin-runtime/types.ts` 傳遞或使用發起者的 session。`tools/orchestrate.ts` 與 `surface/discord/discord-thread-control.ts` 負責路由及已發送訊息的讀取限制。 |
| GitHub 發布與替換 | — | `github/webhook/github-webhook-server.ts` 負責發布提示詞與重送檢查。`github/github-state.ts` 追蹤待完成的中斷。Permalink 與 UUID 產生方式繼承自上游 PR #35 和 #36。 |
| Agent 與投遞 | — | `packages/agent/adapters/ai-sdk/adapter.ts` 處理本機工具呼叫與用量。`packages/request-delivery` 協調投遞，`packages/event-bus/redis-streams-bus.ts` 處理訂閱關閉。 |
| Core 啟動與記憶體診斷 | `runtime/main.ts` 負責啟動 Result 收束。`shared/isolate-memory.ts` 負責探測與收集，`runtime/memory-sampler.ts` 負責定期取樣。 | `runtime/main.ts` 委派啟動流程，`create-core-runtime.ts` 接入收集器、事件診斷與取樣器。`thread-search-worker.ts`、`thread-materializer-worker-isolate.ts` 與 `thread-summarization-worker.ts` 安裝回應程式。重啟 watchdog 政策與上游共用。 |
| 架構檢查 | — | `scripts/architecture/manifest.ts`、`precise-exception-identities.ts` 與 `core-final-boundary-identities.ts` 註冊 Catalina 的邊界。`architecture.test.ts` 涵蓋 Telegram router consumer 的註冊。 |

較早的整合證據見 [11 月 11 日盤點](./fork-integration-20261111/README.md) 與 [10 月維護審查](./fork-review-2026-10-22.md)。

## 相容性與安全邊界

Catalina 沿用上游的 Core 設定版本與儲存遷移政策。Telegram 與 OpenAI 搜尋支援 Core config v2 及 v3，v1 維持凍結。舊版 blob 資料請依文件離線切換，降版前請確認 Native 復原規則與客戶端相容性。
[Fork 設定擴充](../MIGRATIONS.md#downstream-core-config-extensions) ·
[舊版 blob 切換](../MIGRATIONS.md#offline-transcript-and-workflow-blob-cutover) ·
[Native 復原與降版](../MIGRATIONS.md#native-output-recovery-frontier) ·
[客戶端相容性](../MIGRATIONS.md#client-compatibility-release-baseline)

Core 的 Bash 與檔案系統檢查、程式化 workflow 政策及工具伺服器的請求權限，都是應用層的防護。外部外掛與 MCP stdio 在受信任的環境執行。容器內相同 UID 的程序共用檔案系統權限。執行不受信任的程式碼需要明確的隔離邊界。Level 2 伺服器須保留在受信任的網路內。
[信任與失敗邊界](../PROJECT.md#trust-and-failure-boundaries) ·
[儲存與 UID](./docker-deployment.md#storage-and-uid)

## 分支與上游同步政策

`main` 是唯一的長期分支。每項變更使用一條短期分支，例如 `feat/`、`fix/`、`refactor/`、`docs/` 或 `test/`，並在 PR 合併後完成收尾。刪除分支或閒置且乾淨的 worktree 前，須查證分支 tip 是否已納入，以及是否仍有後續工作。開發指南說明變更紀錄、長期文件、選定退役工作的 `archive/<old-branch>` 標籤，以及選定已合併里程碑的附註標籤 `milestone/YYYY-MM-DD-short-name`。
[合併前](../DEVELOPMENT.md#before-merging) · [合併後](../DEVELOPMENT.md#after-merging) ·
[退役工作與歷史](../DEVELOPMENT.md#retired-work-and-history)

自動同步保留上游歷史，在 `chore/sync-upstream-<run-id>-<attempt>` 建立合併 commit。完整 CI 驗證固定的候選版本。通過後，若 `main` 仍在原版本，就快轉更新、刪除候選分支並發布該 SHA。CI 失敗或 `main` 已變動時，保留候選分支供檢查。Git 衝突使用 `automation/sync-upstream` 並開 PR 交由人員審查。審查期間，排程只回報上游進度。手動分析以固定的上游版本和當前 fork `main` 試合併，保留審查者的提交。分析失敗時保留先前的報告。審查結束且分支 tip 已納入基線後，才會刪除分支供下次使用。
[同步流程與分支生命週期](./upstream-sync.md#workflow) ·
[唯讀審查權限](./upstream-sync.md#prompt-and-authority)

保留 fork 的回歸測試，並在移除重疊補丁前比對行為規範。共用路徑收斂後，同步更新嚴格 footprint。

## 更新盤點

1. 分別使用 `gh api repos/{owner}/{repo}/commits/main --jq .sha` 讀取兩邊最新的 main SHA。用
   `git diff <lilac-sha> <catalina-sha>` 比較兩端的內容，並用 `git merge-base --is-ancestor` 確認 fork 已整合的歷史。
2. 使用 `gh api --paginate 'repos/stanley2058/lilac-mono/pulls?state=all&per_page=100'` 查詢所有作者與來源 repository。確認貢獻來源，記錄 UTC 日期與合併 SHA，驗證祖先關係，再比對兩端現存的程式碼與測試。
3. 更新雙語文件及變更紀錄。檢查連結並執行 `git diff --check` 與
   `bun run fork:footprint -- --upstream=<lilac-sha> --strict`。Footprint 從共同祖先檢查上游路徑的改動。盤點使用完整兩端差異，涵蓋 fork 新增的檔案及共同祖先之後的上游變更。
