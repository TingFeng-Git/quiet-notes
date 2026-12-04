# Cloudflare Workers + R2 后端（可选）

这是与 `server/`（Fastify + 本地文件系统）等价的备选后端，面向免费部署。前端只调用 `/api/*`，切换后端无需改动 `src/`。

## 部署步骤

1. 先构建前端（静态资源会随 Worker 一起发布）：

   ```bash
   npm install
   npm run build          # 生成 ../dist
   ```

2. 登录 Cloudflare，创建 R2 bucket：

   ```bash
   npx wrangler login
   npx wrangler r2 bucket create quiet-web-notes
   ```

   Cloudflare 控制台路径：R2 → 创建存储桶 → 名称与 `wrangler.toml` 中 `bucket_name` 一致。免费额度需要先绑定一张银行卡，但不会产生费用。

3. 设置密码 secret（与本地版 `NOTES_PASSWORD` 一致）：

   ```bash
   npx wrangler secret put NOTES_PASSWORD
   ```

   ⚠️ 不设置 secret 时 Worker 会沿用本地默认密码 `quietnotes`，公开部署等于无防护，务必先设置强密码。

4. 部署并验证：

   ```bash
   npx wrangler deploy -c cloudflare/wrangler.toml
   curl https://quiet-web-notes.<你的子域>.workers.dev/api/health
   ```

   如未配置 `[assets]` binding（或构建产物不存在），Worker 会返回一个简短说明页，`/api/*` 仍然可用。

5. 本地调试（可选）：`npx wrangler dev -c cloudflare/wrangler.toml`，需在 `.dev.vars` 中写 `NOTES_PASSWORD=...`，并确保 bucket 存在。

### 鉴权兼容性

与 `server/auth.ts` **逐字节兼容**（已用 `node:crypto` 与 Web Crypto 交叉验证）：

- 派生密钥：`SHA256("quietnotes-token:v1:" + password)`
- token：`base64url(JSON.stringify({ exp: Date.now() + 7 天 })) + "." + base64url(HMAC-SHA256(派生密钥, payload))`
- Worker 签发的 token 可被 Node 的 `verifyToken` 接受，反之亦然；密码不一致时互不信任。
- Workers 没有 `timingSafeEqual`，用逐字节比较代替（最接近的纯 Web 实现）。
- 未设置 secret 时沿用本地版默认密码 `quietnotes`；公开部署务必设置 `NOTES_PASSWORD`。

### wrangler 路径说明

`wrangler.toml` 放在 `cloudflare/` 下，wrangler 4.170.0 会把 `main` 与 `assets.directory` 都按**配置文件所在目录**解析，因此 `main = "worker.ts"`（而不是 `cloudflare/worker.ts`，后者会解析成 `cloudflare/cloudflare/worker.ts` 并部署失败），`../dist` 正好指向仓库根目录的构建产物。

## 免费额度（2026-12 核对）

- Workers：10 万请求/天，每请求 10ms CPU，静态资源请求免费。
- R2：10 GB-月/月，100 万写类操作/月，1000 万读类操作/月，出站流量免费。
- KV 免费写仅 1000/天，不适合存笔记，因此使用 R2。
- 该应用只在手动保存时写云端，额度压力很低。

官方额度说明（免费政策可能调整，部署前请复核）：

- Workers：https://developers.cloudflare.com/workers/platform/pricing/
- R2：https://developers.cloudflare.com/r2/pricing/
- Workers 静态资源：https://developers.cloudflare.com/workers/static-assets/

## 与本地版差异

- **无本地磁盘**：笔记是 R2 对象，key 即 vault 相对路径；文件夹用零字节对象（key 以 `/` 结尾）表示；资产存于 `.assets/`，软删除进入 `.trash/`。`list()` 与 Node 端一致：跳过 `.assets` 及其他隐藏路径，但返回 `.trash/` 下的笔记（供回收站刷新后显示与恢复）。
- **并发**：`customMetadata.version`（内容为 SHA-256）与 Node 端一致；`baseVersion` 不匹配返回 `{ error: 'conflict', current }`，与本地版 API 相同。写入使用 R2 Workers API 的**条件写** `put(..., { onlyIf: { etagMatches | etagDoesNotMatch } })`，在提交时原子校验，避免 head→put 的 TOCTOU；`onlyIf` 失败时 `put()` 返回 `null`，据此返回 409。要求当前 R2 Workers binding（wrangler 4.x / compatibility_date 2026-12-03），文档：https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#conditional-operations 。`baseVersion` 是内容 SHA-256 而非 R2 ETag，因此先在 JS 中比对版本、再把观察到的 ETag 传给 `onlyIf`。若并发写恰好写入完全相同的内容（版本相同但 ETag 不同），条件写仍会失败并返回 409，这是保守且安全的（不会丢失内容）。
- **移动/删除**：R2 没有原生/原子 move，只能先完整列举 key、复制全部对象、再删除来源；中途失败会回滚已复制对象。批量删除按 1000 key 分块（R2 `delete(keys)` 单次上限）。失败可能留下来源或目标副本，错误响应会说明；不存在跨对象的原子事务，详见 https://developers.cloudflare.com/r2/api/workers/workers-api-reference/ 。
- **附件事命名**：`putAsset` 使用客户端提供的 `asset.name`，返回 `.assets/<name>`，正文占位路径可直接命中；name 必须是 1–120 字符的纯文件名（无 `/`、`\`、`..`、控制字符）且扩展名与 MIME 白名单匹配，否则报错；name 缺失时回退到 `<时间戳>-<随机>.<ext>`。同名上传直接覆盖。
- **SPA 深链接**：`/api/*` 之外若 assets binding 返回 404，会回退请求 `/index.html`；只有未配置 assets binding 时才返回说明页。
- **S3 导出**：R2 bucket 支持 S3 兼容 API，可用任意 S3 客户端导出；不要依赖本地目录直接打包。
- **CPU 限制**：单请求 10ms CPU，不适合在请求内做全库重解析；树接口直接以一次分页列举构建。
- **Durable Objects（未来可选）**：如需多人实时协同，可用带 SQLite 的 Durable Object 替换部分路径元数据；当前单用户手动保存场景不需要。

## 文件

- `store.ts`：`R2Store implements NoteStore`，全部使用 Web Crypto / `atob` / `TextEncoder`，无 `node:fs` / `Buffer`。
- `worker.ts`：Worker `fetch` 入口与 REST 路由。
- `wrangler.toml`：绑定配置与免费额度注释。
- `env.d.ts`：最小 `Env` 类型声明，避免依赖 `@cloudflare/workers-types`。
