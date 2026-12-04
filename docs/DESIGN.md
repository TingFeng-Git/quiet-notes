# Quiet Web Notes — 设计说明

## 目标

把 quiet.md 的书写手感搬到 Web，并补上它缺失的多端同步：Windows / Android 手机 / Android Pad 共用一份笔记库。

## 核心决策

| 项 | 决定 |
|---|---|
| 存储 | 笔记以 `.md` 文件存于服务端目录；未来可切到 Cloudflare R2 |
| 编辑器 | Milkdown Crepe（ProseMirror + remark），WYSIWYG 边写边渲染 |
| 云端写入 | 只在用户按 `Ctrl/Cmd+S` 或点「保存并同步」时发生一次 |
| 本地保护 | 编辑过程每 3–5 秒写本地 IndexedDB 草稿，不产生云端请求 |
| 并发 | SHA-256 版本令牌 + `If-Match` 语义；冲突时保留副本，双方内容不丢 |
| 拉取 | 应用启动 / 从后台切回前台时比对一次 ETag；不轮询、不自动覆盖未保存内容 |
| 离线 | 离线保存进入待发送队列，恢复网络后自动补传 |
| 搜索 | 浏览器内 MiniSearch 对缓存正文做全文搜索 |
| 部署 | 先在这台沙箱验证；可选 Docker 自托管或 Cloudflare Workers + R2 免费部署 |

## API 契约

见 `shared/types.ts`。后端实现：`server/store.ts`（文件系统）；Cloudflare 实现：`cloudflare/store.ts`（R2）。
前端只依赖 `/api/*`，不依赖任何 Node API，因此切换后端不需要改 UI。

## 目录

- `shared/` — 前后端共享类型与纯路径工具
- `server/` — Fastify + 文件系统 NoteStore
- `src/` — React 前端
- `cloudflare/` — Worker + R2 适配器（可选）
- `tests/` — 单元/集成测试

## Cloudflare 免费额度（2026-12 核对）

- Workers：10 万请求/天，10ms CPU/请求，静态资源请求免费
- R2：10 GB-月/月，100 万写类操作/月，1000 万读类操作/月，出站免费
- D1：5 GB（单库 500MB），500 万行读/天，10 万行写/天
- Workers KV 写仅 1000/天，不适合存笔记
- Durable Objects（SQLite 版）免费可用，未来做实时协同再引入

手动保存的写入频率远低于额度；打字过程完全不发云端请求。
