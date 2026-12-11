# HANDOFF — build-monitor（打包進度網頁）

## 狀態
- 規劃完成，使用者已確認方案（2026-12-11）。
- 2026-12-11 已實作完成：index.html／app.js／style.css／mock.js／robots.txt，假資料（`?mock=running|stuck|failed|idle`）截圖驗過。
- 下一步：使用者開 GitHub Pages（Settings → Pages → main / root）、貼 token，實際觸發一次打包對照。

## 目標（使用者原話）
「做一個網頁之類的去查看打包進度 讓我知道現在在幹嘛 還要多久 不然我每次都會一直問打包進度 編譯進度」

## 已定案的決定
- 純前端單頁（一個 index.html，可拆 js/css），放 **公開 repo `build-monitor` 的 GitHub Pages**。
- 不部署 Cloudflare Worker、不改任何 App 的 workflow、不動任何資料。
- 瀏覽器直接呼叫 GitHub REST API（api.github.com 支援 CORS）。
- 使用者的 **fine-grained 唯讀 token**（Actions: Read、Metadata: Read）只存在瀏覽器 localStorage，絕不寫進 repo。
- **程式碼裡不寫任何 App／repo 名稱**：repo 清單由 token 可存取的 repo 自動取得（`GET /user/repos`，實作時先驗證 fine-grained token 回傳的就是勾選的 repo；不行就改成讓使用者在頁面上輸入 repo 名並存 localStorage）。
- 沒 token 時只顯示「請貼上 token」輸入框。
- 加 `<meta name="robots" content="noindex,nofollow">` 與 `robots.txt`（Disallow: /）。
- **不做通知**（完成／失敗通知由使用者的 Claude Duet 負責）。
- 手機與電腦都要好看（RWD），介面繁體中文。

## 畫面需求
1. 每個 repo 一張卡：打包中的排最上面；沒在跑的顯示上一次結果（成功／失敗、時間）。
2. 打包中：目前步驟名稱（醒目）、所有步驟清單 ✅ / ⏳ / ⬜ / ❌、進度條、「預計還要 X 分鐘，約 HH:MM 完成」。
3. 目前步驟耗時 > 歷史中位數 2 倍 → 黃色「可能卡住」。
4. 失敗 → 紅色顯示失敗步驟 + 按鈕連到該 job 的 GitHub 頁（`html_url`）。
5. 每 15 秒更新（有打包中時）；都沒在跑時 60 秒一次。顯示「最後更新時間」。
6. token 失效／過期（401）→ 清楚提示重新貼 token。

## ETA 演算法
- 歷史：`GET /repos/{o}/{r}/actions/workflows/{workflow_id}/runs?status=success&per_page=10`，每個 run 再抓 `/actions/runs/{id}/jobs`。
  已完成的 run 不會變，**結果快取在 localStorage**，省 API 次數。
- 以「job 名稱 + step 名稱」對應，每步取耗時**中位數**。
- 剩餘 = max(0, 目前步驟中位數 − 已跑時間) + 後續各步中位數總和。
  已超過中位數時，目前步驟以「再 1 分鐘」計，並顯示可能卡住。
- 多個 job：依 job 順序累加（needs 依賴先簡單當串行）。
- 沒歷史：顯示「第一次打包，無法估算」。
- 限制：API 只到 step 層級，跑完前拿不到即時 log；大步驟（xcodebuild）內部無百分比，進度條依中位數線性推進。

## 用到的 API
- `GET /user/repos?per_page=100`（列 repo）
- `GET /repos/{o}/{r}/actions/runs?per_page=5`（最新 run 狀態）
- `GET /repos/{o}/{r}/actions/runs/{run_id}/jobs`（steps：status、conclusion、started_at、completed_at）
- 額度：有 token 5000 次／小時，依上面頻率足夠。

## 使用者要做的事（尚未完成）
1. 建公開 repo `build-monitor`（勾 Add README）。
2. 建 fine-grained token（Actions 唯讀，勾 App repo），自己保存，不貼到聊天。
3. 開新 Sonnet 工作串時選 `build-monitor` repo。
4. （若工作串無法用 API 開 Pages）Settings → Pages → Deploy from a branch → main / (root)。

## 驗收
- 用 Playwright 開頁，用假資料（mock fetch）截圖：打包中、可能卡住、失敗、無 token 四種狀態。
- 使用者實際觸發一次打包，對照網頁顯示的步驟與 GitHub 頁面一致。
