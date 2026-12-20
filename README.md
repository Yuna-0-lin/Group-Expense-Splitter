# Split — 多人分帳 App

給朋友一起出遊分攤費用的小型全端 App。建立群組、加入成員、記錄支出（可平均分攤、指定金額、依百分比或依份數分攤），並查看每個人的餘額，以及用最少轉帳次數算出的「結算」方案。任何一個瀏覽器的變更，都會即時顯示在所有開啟中的瀏覽器上。

## 如何執行

### 使用 Docker（最簡單）

只需要安裝 [Docker](https://docs.docker.com/get-docker/)，不需要 Node.js，也不用 `npm install`。

下載專案：

```bash
git clone https://github.com/Yuna-0-lin/Group-Expense-Splitter.git
```

進入資料夾：

```bash
cd Group-Expense-Splitter
```

建置映像檔、啟動 App，完成後會印出 http://localhost:3000：

```bash
./start.sh
```

之後常用的指令：

停止 App（資料會保留）：

```bash
./start.sh stop
```

查看是否正在執行：

```bash
./start.sh status
```

持續顯示記錄：

```bash
./start.sh logs
```

更換連接埠（例如改用 8080）：

```bash
PORT=8080 ./start.sh
```

移除所有東西，包含資料和建置出來的映像檔（執行前會要求你輸入 `yes` 確認）：

```bash
./start.sh clean
```

同上，但略過確認，直接刪除：

```bash
./start.sh clean -y
```

注意事項：

- 資料存放在 Docker volume（`splitter-data`），停止、重啟、重新建置都不會遺失；只有 `clean` 會刪掉它。
- 請只執行單一容器：即時更新保存在記憶體中，多個副本之間不會看到彼此的變更。
- Windows 使用者請在 WSL 中執行這個腳本。
- Podman 也能使用：找不到 Docker 時，腳本會自動改用它。

### 不使用 Docker

需要 **Node.js ≥ 22.13**（使用內建的 `node:sqlite`，不必編譯任何原生套件，也不用安裝資料庫伺服器）。

下載專案：

```bash
git clone https://github.com/Yuna-0-lin/Group-Expense-Splitter.git
```

進入資料夾：

```bash
cd Group-Expense-Splitter
```

安裝套件：

```bash
npm install
```

建置前端，並在 http://localhost:3000 同時提供前端與 API：

```bash
npm start
```

資料存放在 `data/app.db`（可用 `DB_PATH=...` 更改，連接埠用 `PORT=...`）。

其他指令：

開發模式：API 自動重載（:3000）+ Vite 開發伺服器（:5173，代理 /api）：

```bash
npm run dev
```

執行測試（金額邏輯 + API 整合測試，vitest）：

```bash
npm test
```

型別檢查：

```bash
npm run typecheck
```

想在手機上開啟，請使用你電腦的區域網路 IP（`npm run dev` 會讓 Vite 監聽所有網路介面）。透過一般的 `http://<區網IP>` 連線時，瀏覽器會隱藏分享與剪貼簿功能，所以「分享」會改成顯示連結讓你自行複製。

### API 文件（Swagger）

伺服器執行時，開啟 **http://localhost:3000/api/docs**。原始的 OpenAPI 3.1 規格在 http://localhost:3000/api/openapi.json，可以匯入 Postman 或 Insomnia，也可以用它產生客戶端程式。

在瀏覽器中試跑一次完整流程：

1. **Groups → `POST /api/groups` → Try it out → Execute。** 範例會建立「Lisbon trip」群組，成員是 Ann、Bob 和 Cat。請從回應中複製 `id` 和各成員的 `id`。
2. **Expenses → `POST /api/groups/{groupId}/expenses`。** 貼上群組 id，再從 *Examples* 下拉選單選一個範例（`equal`、`exact`、`percent`）。範例使用的成員 id 是 1、2、3，只有全新資料庫中的第一個群組才對得上；否則請換成第 1 步取得的 id。
3. **Groups → `GET /api/groups/{groupId}`** 會顯示餘額和結算方案，都由伺服器計算。
4. 要編輯或刪除時，請帶上該筆支出目前的 `version`。版本過舊會回傳 `409`。

也可以試試錯誤的輸入：`"amount": "1.5"`，或百分比加起來不是 100，都會回傳 `400` 和易讀的訊息。`GET /api/groups/{groupId}/events` 是 Server-Sent Events 串流，規格裡有記載，但 Swagger UI 無法顯示，請改用 `curl -N http://localhost:3000/api/groups/<id>/events`。

## 技術架構

全程使用 TypeScript：伺服器端是 Express 5 + zod，資料庫是透過 `node:sqlite` 使用的 SQLite，前端是 React 19 + Vite。同一種語言讓請求／回應型別（`shared/types.ts`）和金額邏輯（`shared/money.ts`）在前後端是同一份檔案。

```
shared/money.ts     純金額邏輯：解析、四捨五入、分攤、餘額、結算
shared/types.ts     API 型別
shared/names.ts     成員名稱正規化（唯一性判斷用的 key）
server/db.ts        資料表結構、遷移、交易輔助函式
server/app.ts       HTTP API、驗證、SSE 變更通知
server/openapi.ts   提供給 Swagger UI 的 OpenAPI 3.1 規格
server/index.ts     進入點；同時提供建置好的前端
server/*.test.ts    單元測試（金額）與 HTTP 整合測試（API）
web/src/            React 前端
```

## 設計決策

### 金額

- **新台幣整數元，以整數儲存。** 幣別是新台幣，沒有小數。金額以整數元字串傳遞（`"100"`），用正規表示式解析；JSON 數字型別的金額會被拒絕。小數會被拒絕，金額必須大於 0，上限是 NT$10M，確保所有中間運算結果都精確。儲存與回傳的值（`amountCents`）維持 ×100 的最小單位（NT$1 = 100），所以改成新台幣之前建立的資料庫仍然有效，但所有新的金額都是 100 的倍數。API 本身很嚴格（不接受 `NT$`、不接受千分位逗號）；前端會先整理使用者在手機上輸入的內容（`NT$1,234` → `1234`）。
- **四捨五入 = 最大餘數法。** 每個人先拿到自己精確份額（整數元）的無條件捨去值；剩下的元數依小數餘數由大到小分配，餘數相同時依成員順序。各人份額加總一定剛好等於總額。`NT$100 / 3` → `34, 33, 33`。百分比分攤用同一套程式（`NT$101` 以 50/25/25 分 → `51, 25, 25`），依份數分攤也是（權重 1–100，所以一對情侶可以算 2 份：`NT$101` 以 2:1:1 分 → `51, 25, 25`）。
- **指定金額必須剛好等於總額，百分比必須剛好是 100%。** 錯誤訊息會說明差多少。我選擇直接拒絕而不是默默調整，因為默默挪動金額，正是大家在分帳時一定會注意到的那種 bug。
- **餘額**是每位成員的 `已付 − 應付`，全體加總永遠是 0。
- **結算是真正的最少轉帳次數**，不只是貪婪演算法。當 *k* 個人的餘額不為 0 時，最佳解是 *k − p* 次轉帳，其中 *p* 是最多可以切分出的互不重疊、加總為 0 的子群組數量。用位元遮罩動態規劃找出 *p*（O(2ᵏ·k)），再用貪婪法結算每個子群組。測試會用獨立的暴力解法驗證，並包含一個純貪婪法要轉 6 次、最佳解是 5 次的案例。超過 18 人時會退回貪婪法（仍然不超過 n−1 次轉帳），因為精確解是 NP-hard 問題。
- 前端會引入同一份 `shared/money.ts`，在輸入時即時預覽每人的金額，但**以伺服器為準**：伺服器會重新計算一切，並儲存算出來的結果。

### API

互動式文件在 **http://localhost:3000/api/docs**（見上方「API 文件（Swagger）」）。

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| `POST` | `/api/groups` | `{ name, members: (string \| { name, emoji? })[] }` |
| `GET` | `/api/groups/:id` | 成員、支出、餘額、結算（全部由伺服器計算） |
| `POST` | `/api/groups/:id/members` | `{ name, emoji? }`（`emoji`：剛好一個 emoji，作為頭像） |
| `PATCH` | `/api/groups/:id/members/:memberId` | `{ emoji?, transferMethods? }`：頭像，以及／或是這位成員的收款方式，最多 8 筆 `{ method, detail }`（`bank`、`linepay`、`jkopay`、`taiwanpay`、`easywallet`、`pxpay`、`pipay`、`paypal`、`other`），會取代舊清單；`emoji: null` 或 `[]` 代表清除 |
| `POST` | `/api/groups/:id/pool/entries` | `{ kind: "in" \| "out", amount, note? }`：記錄存入或支出公積金的整數新台幣金額；不屬於任何成員 |
| `DELETE` | `/api/groups/:id/pool/entries/:entryId` | 軟刪除一筆公積金記錄 |
| `DELETE` | `/api/groups/:id/members/:memberId` | 封存；如果該成員在有效支出中則回傳 409 |
| `POST` | `/api/groups/:id/expenses` | `{ description, category?, amount, paidBy, split }`：`category` 為 `food snack drink lodging transport ticket shopping gift fun medical other` 之一；前端用 emoji 按鈕選擇，並把類別名稱當作 `description` 送出 |
| `PUT` | `/api/groups/:id/expenses/:expenseId` | 內容同上，另加 `version` |
| `DELETE` | `/api/groups/:id/expenses/:expenseId?version=n` | 軟刪除 |
| `GET` | `/api/groups/:id/expenses/:expenseId/history` | 所有修訂版本 |
| `GET` | `/api/groups/:id/events` | Server-Sent Events：群組有任何變更就送出 `change` |

`split` 是下列其中一種：`{ mode: "equal", memberIds }`、`{ mode: "exact", shares: [{ memberId, amount }] }`、`{ mode: "percent", shares: [{ memberId, percent }] }`、`{ mode: "shares", shares: [{ memberId, weight }] }`（`weight` 是 1 到 100 的整數）。

驗證順序：先用 zod 檢查格式（回傳 400，並附上各欄位的詳細錯誤），再檢查金額規則（回傳 400 和易讀訊息），最後檢查群組成員資格（付款人和每個分攤對象都必須是*這個*群組的有效成員；錯誤訊息會指出是誰，例如表單開著的時候有人被移除）。找不到群組或支出回傳 404，衝突回傳 409，內容過大回傳 413。

### 資料模型

```
groups(id, name, created_at)
members(id, group_id, name, name_key, emoji, transfer_methods, archived_at)      同一群組內，有效成員的 name_key 不可重複
pool_entries(id, group_id, kind, amount_cents, note, created_at, deleted_at)   共用現金盒（公積金）
expenses(id, group_id, description, category, amount_cents, paid_by, split_mode, is_payment,
         version, created_at, updated_at, deleted_at)
expense_splits(expense_id, member_id, input_value, amount_cents)
expense_revisions(expense_id, version, action, snapshot, created_at)   只新增、不修改
```

- `expense_splits` 同時存著使用者輸入的內容（`input_value`：金額、基點或份數權重）和算出來的 `amount_cents`。餘額只讀算好的金額；編輯表單則會把原本輸入的內容還原回去。
- **編輯後歷史仍然一致：** 編輯會在同一個交易中取代分攤並新增一筆修訂快照；刪除是軟刪除，加上一筆 `delete` 修訂。任何東西都不會在沒有痕跡的情況下被覆蓋，編輯失敗時也會保持原本的分攤不變。
- **樂觀並行控制：** 每次寫入都必須帶上它所依據的 `version`。如果兩個人同時編輯同一筆支出，第二個人會收到 409，而不是默默蓋掉第一個人的修改。
- **成員只會封存，不會刪除**，而且只有在他不在任何有效支出中時才能封存，所以舊的修訂記錄永遠查得到名字，餘額也不可能指向一個不存在的人。
- **成員名稱在同一群組內不分大小寫、不分 Unicode 形式都不可重複**（`Émile` = `émile`）。SQLite 的 `NOCASE` 只處理 ASCII，所以 App 另外儲存 `name_key`（NFKC 正規化 + 轉小寫）並為它建立索引。舊資料庫會在啟動時就地遷移。
- **新增分攤方式時，舊資料庫的 `expenses` 資料表要重建**，因為 SQLite 無法修改 `CHECK` 限制。重建期間會暫時關閉外鍵，否則刪掉舊資料表時會連帶刪除所有分攤和修訂記錄。
- **共用現金盒（公積金）刻意放在帳本之外。** 團體通常把它當作錢包裡的實體現金，所以事後沒有什麼需要結清，也不會有人為了一份無法公平分攤的路邊攤而被追究。它只是一張記錄存入與支出的資料表（`pool_entries`），加上一個可能變成負數的累計餘額。記錄不屬於任何成員，不會影響餘額或結算，並且和支出一樣採軟刪除。最後伺服器會把餘額換算成 `pool.refunds`：由所有有效成員平均分（整數新台幣，多出來的元數給名單前面的人）。正數代表要退回，負數代表大家要補。前端把它顯示在「結算」裡；這只是參考資訊，不會併入轉帳方案，因為現金盒沒有記錄是誰存了多少。
- **每個群組最多 50 位有效成員**，和分攤人數上限相同，所以平均分攤永遠可以包含所有人。
- **App 只做到結論這一步。** 結算是唯讀的方案（「Bob 付給 Ann NT$33」）；大家接著用自己的銀行或支付 App 轉帳，所以沒有「已付」按鈕，也沒有付款記錄的資料表。舊版本記錄的付款可能還留在較早的資料庫裡（`is_payment = 1`）；它們仍會計入餘額，在支出清單中以斜體顯示，也可以編輯或刪除。

### 前端

- 行動裝置優先。「新增支出」是固定在畫面下方的大按鈕；表單開啟時會自動聚焦在金額欄並叫出數字鍵盤（`inputmode="numeric"`），付款人依據「我是」預先選好（每台裝置各自記住），分攤方式預設為*所有人平均分*。典型的輸入流程：輸入金額、點一個類別按鈕（預設選好 🍜 餐飲）、按儲存。
- 「結算」先顯示檢視者自己的款項（由「我是」決定檢視者是誰）：💸 你要付給誰（附上對方可複製的轉帳資訊）、👶 還錢（誰要付給你）、🐓 你在公積金剩餘中的份額，以及一行總結。其他人的款項會收合起來。「我的轉帳資訊」是個摺疊面板，儲存前保持展開，儲存後自動收起；不另外列出所有人的資訊，因為它會顯示在「結算」裡你要付款的那個人旁邊。「每人收支總覽」（原本的「餘額」）是結算背後的說明：淨額 = 已付 − 應付。
- 即時同步：每個可見的頁面會開啟一個 `EventSource`；收到 `change` 時重新取得群組快照。隱藏的分頁會關閉串流，變成可見時再重新取得資料，因為瀏覽器對同一個主機只允許約 6 條 HTTP/1.1 連線，背景分頁的串流會讓前景分頁拿不到連線。任何動作失敗後（例如 409）頁面也會重新取得資料，因為失敗通常代表畫面已經過期。伺服器重啟後，`EventSource` 會自行重新連線。

## 取捨與限制

- **沒有身分驗證。** 存取靠的是猜不到的群組連結（72 位元隨機）。適合朋友出遊使用，不適合任何敏感內容。
- **每個群組只有單一幣別**，不能選幣別符號。
- **SSE 的廣播只在單一程序內。** 要同時跑多個伺服器實例，就得在 `ChangeFeed` 後面接 Redis pub/sub（或 Postgres 的 `LISTEN/NOTIFY`）。
- **SQLite** 在這個規模剛剛好（一個檔案、支援交易、重啟後資料還在）。要換成 Postgres，主要就是替換 `db.ts`。
- 平均分攤時多出來的零頭永遠給名單中較前面的成員，所以經過很多筆支出後，同一個人可能會多吸收幾元。輪流分配餘數會更公平。
- 在某些 Node 版本中，`node:sqlite` 啟動時仍會印出「experimental」警告，無害。

## 接下來想做的事

- 讓零頭在不同支出之間輪流或隨機分配，不要總是同一個人多付。
- 多幣別，並在輸入當下記錄每筆支出的匯率。
- 顯示是誰做了什麼修改（需要輕量的身分機制：可以把「我是」的選擇隨寫入請求一起送出）。
- 刪除的復原功能（修訂記錄的資料表已經有所需的全部資料）。
- 用 Playwright 為我手動驗證過的前端流程寫端對端測試。
- 逐項分攤收據（分別分攤每個品項）和收據照片。

## 我如何與 AI 助手協作

整個專案我使用 omp AI agent harness 工具，主要考量是成本。我先做好設計決策（整數金額、最大餘數法四捨五入、以伺服器為準的計算、有版本且軟刪除的支出加上修訂記錄、用 SSE 做即時更新），並在寫任何程式之前自己審閱過；接著由助手用預先寫好的提示詞啟動子代理，負責實作、撰寫測試，以及端對端驗證。
