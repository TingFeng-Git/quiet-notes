import { buildApp } from './app'
import { loadConfig } from './config'
import { qiniuStoreFromEnv } from './qiniu'
import { FileStore } from './store'

const config = loadConfig()
const qiniuStore = qiniuStoreFromEnv()
const store = qiniuStore ?? new FileStore(config.vaultPath)
const app = buildApp(store, config)

async function runTrashCleanup(): Promise<void> {
  try {
    const removed = await store.cleanupTrash(config.trashRetentionDays)
    console.log(`  回收站清理: ${removed} 个过期文件`)
  } catch (err) {
    console.error('回收站清理失败:', err)
  }
}

await runTrashCleanup()

try {
  await app.listen({ port: config.port, host: config.host })
  console.log(`✓ Quiet Notes 已启动: http://${config.host}:${config.port}`)
  console.log(`  存储: ${qiniuStore ? '七牛云 Kodo' : config.vaultPath}`)
  console.log(`  登录密码: ${'*'.repeat(Math.max(1, config.password.length))} (由 NOTES_PASSWORD 配置)`)
} catch (err) {
  console.error('启动失败:', err)
  process.exitCode = 1
}

setInterval(() => {
  void runTrashCleanup()
}, 6 * 60 * 60 * 1000).unref()

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0))
  })
}
