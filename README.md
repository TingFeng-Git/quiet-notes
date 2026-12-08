# Quiet Web Notes

一个安静、快速、多端同步的 Markdown 笔记应用。向 [quiet.md](https://github.com/s1dashu/quiet-md) 的书写体验与视觉致敬，但运行在 Web 上，补上 Windows / Android 手机 / Android Pad 之间的同步。

- **笔记就是普通 `.md` 文件**：服务端目录里的真实文件，可被任何编辑器打开、被 Git 管理。
- **WYSIWYG 编辑**：基于 [Milkdown Crepe](https://milkdown.dev/)，输入 Markdown 即时排版，支持表格、代码高亮、KaTeX 公式、图片、5 种 GitHub Alerts 风格高亮块。
- **中文斜杠菜单**：`/` 唤出分组菜单，支持拼音、首字母和英文别名（如 `/gao`、`/hlk`、`/callout` 都能插入高亮块）。
- **只在保存时同步**：打字只写本地 IndexedDB；按 `Ctrl/Cmd+S` 或点「保存并同步」才向服务器写入一次。
- **离线可用**：断电/断网继续写，恢复网络后自动补传已保存的改动。
- **冲突不丢数据**：SHA-256 版本校验，冲突时保留双方副本。
- **多端适配**：桌面三栏、Pad 双栏、手机单栏；可安装为 PWA。
- **多种主题**：纸感、静谧、暖阳、夜读，支持明暗切换。

![编辑器](docs/screenshots/editor-light.png)

| Pad | 手机 | 冲突处理 |
| --- | --- | --- |
| ![Pad](docs/screenshots/tablet.png) | ![手机](docs/screenshots/phone-editor.png) | ![冲突](docs/screenshots/conflict.png) |

## 快速开始

```bash
npm install
cp .env.example .env      # 修改 NOTES_PASSWORD 和 VAULT_PATH
npm run build
npm start
```

打开 `http://localhost:3000`，使用 `NOTES_PASSWORD` 登录。

开发模式：

```bash
npm run dev               # 后端 3000 + Vite 5173，/api 自动代理
```

## 配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `NOTES_PASSWORD` | `quietnotes`（仅开发） | 登录密码；`NODE_ENV=production` 且未设置时服务拒绝启动 |
| `VAULT_PATH` | `/data/workspace/mynotes-vault` | 笔记库目录，请放在持久卷上 |
| `PORT` | `3000` | 服务端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `TRASH_RETENTION_DAYS` | `30` | 回收站自动清理天数；`0` 表示永不自动删除 |
| `ASSET_GC_DAYS` | `0` | 孤儿附件清理宽限期（天）；`0` 表示关闭定时清理 |
| `ASSET_GC_MAX_DELETES` | `500` | 单轮最多删除的孤儿附件数量 |
| `NODE_ENV` | - | `production` 时同时服务 `dist/` 静态文件（且必须设 `NOTES_PASSWORD`） |
| `QINIU_ACCESS_KEY` 等 | - | 七牛凭据三件套齐全时启用七牛后端，见下方部署说明 |

## 同步规则

1. 编辑过程中每 3–5 秒把草稿写入浏览器 IndexedDB，**不发云端请求**。
2. 点保存 / `Ctrl/Cmd+S`：一次 `POST /api/sync`，正文与附件一起提交。
3. 服务端用内容 SHA-256 作版本令牌；`baseVersion` 不匹配返回 `409`，前端另存冲突副本并在对话框中让你选择保留哪份。
4. 应用启动、从后台切回前台时比对一次远端版本；有更新只提示，不覆盖本地未保存内容。
5. 离线保存进入待发送队列，`online` 事件触发后自动补传。

## 附件清理

附件存放在共享的 `.assets/` 目录，多篇笔记可以引用同一张图。所以从正文删掉图片、或把笔记删进回收站时，附件不会立即删除——否则其它笔记或从回收站恢复的笔记会图裂。

```bash
npm run assets:gc                  # 默认 dry-run，只列出候选，不删除
npm run assets:gc -- --apply --yes # 真正删除（不可逆，建议先备份笔记库/七牛桶）
```

- 只有「全库无引用（含 `.trash/`）」且修改时间超过宽限期（默认 30 天）的附件才会被删除。
- 宽限期用于保护离线设备和尚未保存回服务端的冲突副本；冲突副本只在本地时服务端看不到其引用，请尽快保存。
- 定时清理默认关闭：设置 `ASSET_GC_DAYS=30` 后，每 6 小时随回收站清理一起运行；`ASSET_GC_MAX_DELETES` 限制单轮删除数量。
- 删除不可逆，首次 `--apply` 前请先备份。

## 部署

### 沙箱 / 任意 Linux 主机

```bash
npm run build
NOTES_PASSWORD='换成你的密码' VAULT_PATH=/data/notes npm start
```

在 instabox 沙箱里可以用 `instabox-port publish 3000` 得到临时公网地址，手机/Pad 直接访问；机器停止后地址失效。

### Docker

```bash
NOTES_PASSWORD='换成你的密码' docker compose up -d --build
```

笔记落在 `./vault`，删除容器不会删除笔记。

### 七牛云 Kodo 后端（当前生产部署）

同时设置 `QINIU_ACCESS_KEY`、`QINIU_SECRET_KEY`、`QINIU_BUCKET` 后，Node 服务改用七牛桶存储（笔记仍是 `.md` 对象，经 S3 兼容接口读写，批量移动/删除走七牛原生 batch API）；只设置其中部分时仍回落到本地文件目录。可选：`QINIU_REGION`（默认 cn-east-1）、`QINIU_S3_BUCKET`（S3 空间名与桶名不同时）、`QINIU_ENDPOINT`。免费额度：10 GB 存储 / 10 万次写 / 100 万次读每月，手动保存远低于此。

### HTTPS

PWA 安装、Android 浏览器部分能力需要 HTTPS。生产环境建议用 Caddy/Nginx 反向代理并签发证书，或部署在自带 HTTPS 的 PaaS 上。

## 目录结构

```
shared/       前后端共享类型、路径工具
server/       Fastify + 文件系统 NoteStore
src/          React 前端（Milkdown / Dexie / MiniSearch）
cloudflare/qiniu/  七牛 Kodo 存储实现（Node 服务在用）
tests/        后端集成测试与路径测试
docs/         设计说明
scripts/      校验与运维脚本
```

## 测试

```bash
npm test          # 后端集成 + 七牛单元 + 前端工具测试
npm run typecheck # 全量 TypeScript 检查
npm run build     # 生产构建
./scripts/verify.sh
```

浏览器 E2E 使用本机 Chromium + Puppeteer（脚本不随仓库分发），覆盖登录、打开笔记、输入、`Ctrl+S` 保存、刷新持久化、搜索、主题、手机/Pad 响应式、重命名、回收站、冲突、离线补传。

## 已知限制

- 首版不做实时协同与字符级 CRDT 合并；同一篇笔记两端都保存时走冲突副本流程。
- 搜索在浏览器本地对已缓存笔记做全文检索，首次打开需要把笔记同步到本地。
- 附件通过保存动作上传，未保存前以 data URL 留在正文里；客户端不做图片压缩/缩放，大图会原样以 base64 上传（单附件上限 8MB）。
- 附件不会随笔记删除立即清理：孤儿附件靠引用扫描 + 宽限期回收；冲突副本保存回服务端之前，其附件引用对服务端不可见。
- 文件夹删除进回收站后按单篇还原（原位置记录保存在本机，换设备恢复回到根目录）；文件夹离线重命名尚未接入。
- 切换笔记时编辑器实例会重建（每篇笔记独立的撤销历史与重置位置，代价是切换瞬间有挂载开销）。
- `src/App.tsx` 仍是一个较大的根组件，主题/Toast 已抽成 hooks，其余同步与 CRUD 逻辑尚未完全拆分，后续重构需配合回归验证。
- GitHub Actions CI 工作流（`.github/workflows/ci.yml`）尚未推送：当前 GitHub token 缺 `workflow` 作用域；补作用域后即可推送（`gh auth refresh -h github.com -s workflow`）。本地可用 `./scripts/verify.sh` 做同样的 typecheck + 测试 + 构建校验。
- 百万字级性能不是目标；这是浏览器应用，适合个人笔记规模。

## License

MIT
