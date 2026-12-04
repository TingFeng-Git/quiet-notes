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
| `NOTES_PASSWORD` | `quietnotes` | 登录密码，**部署到公网前必须修改** |
| `VAULT_PATH` | `/data/workspace/mynotes-vault` | 笔记库目录，请放在持久卷上 |
| `PORT` | `3000` | 服务端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `TRASH_RETENTION_DAYS` | `30` | 回收站自动清理天数；`0` 表示永不自动删除 |
| `NODE_ENV` | - | `production` 时同时服务 `dist/` 静态文件 |

## 同步规则

1. 编辑过程中每 3–5 秒把草稿写入浏览器 IndexedDB，**不发云端请求**。
2. 点保存 / `Ctrl/Cmd+S`：一次 `POST /api/sync`，正文与附件一起提交。
3. 服务端用内容 SHA-256 作版本令牌；`baseVersion` 不匹配返回 `409`，前端另存冲突副本并在对话框中让你选择保留哪份。
4. 应用启动、从后台切回前台时比对一次远端版本；有更新只提示，不覆盖本地未保存内容。
5. 离线保存进入待发送队列，`online` 事件触发后自动补传。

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

### Cloudflare Workers + R2 / 七牛云（免费额度）

见 [`cloudflare/README.md`](cloudflare/README.md)。两种后端都可用：R2（需要开通 R2 订阅）或七牛云 Kodo（实名即可，不需要绑卡；通过 S3 兼容接口读写）。架构是 Worker + 对象存储（笔记仍是 `.md` 对象），API 与本地版一致，前端不需要改。免费额度：Workers 10 万请求/天；R2 10 GB-月，或七牛 10 GB 存储 / 10 万次写 / 100 万次读每月；手动保存的频率远低于额度。

### HTTPS

PWA 安装、Android 浏览器部分能力需要 HTTPS。生产环境建议用 Caddy/Nginx 反向代理并签发证书；Cloudflare 版本自带 HTTPS。

## 目录结构

```
shared/       前后端共享类型、路径工具
server/       Fastify + 文件系统 NoteStore
src/          React 前端（Milkdown / Dexie / MiniSearch）
cloudflare/   Worker + R2 适配器（可选）
tests/        后端集成测试与路径测试
docs/         设计说明
scripts/      校验脚本
```

## 测试

```bash
npm test          # 30 个后端集成/单元测试
npm run typecheck # 全量 TypeScript 检查
npm run build     # 生产构建
./scripts/verify.sh
```

浏览器 E2E 使用本机 Chromium + Puppeteer（脚本不随仓库分发），覆盖登录、打开笔记、输入、`Ctrl+S` 保存、刷新持久化、搜索、主题、手机/Pad 响应式、重命名、回收站、冲突、离线补传。

## 已知限制

- 首版不做实时协同与字符级 CRDT 合并；同一篇笔记两端都保存时走冲突副本流程。
- 搜索在浏览器本地对已缓存笔记做全文检索，首次打开需要把笔记同步到本地。
- 附件通过保存动作上传，未保存前以 data URL 留在正文里。
- 文件夹的彻底删除/恢复、离线重命名尚未接入。
- 百万字级性能不是目标；这是浏览器应用，适合个人笔记规模。

## License

MIT
