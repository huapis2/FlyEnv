// Opt-in, networked check. Never use the user's FlyEnv directory or global package prefix.
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import { LspManager } from '../src/fork/module/LSP/Manager'

const base = await mkdtemp(join(tmpdir(), 'flyenv lsp smoke '))
try {
  const installer = createInstaller({
    ...process.env,
    npm_config_cache: join(base, 'npm'),
    npm_config_fetch_retries: '1',
    npm_config_fetch_timeout: '35000',
    GOFLAGS: '-modcacherw',
    GOPATH: join(base, 'go'),
    GOMODCACHE: join(base, 'gomod'),
    GOCACHE: join(base, 'gocache')
  })
  const manager = new LspManager(base, installer.install, installer.requirements)
  const ids = process.argv.slice(2)
  const results = await Promise.allSettled(
    (ids.length ? ids : ['pyright', 'gopls', 'lua-language-server']).map(async (id) => {
      const progress = (s: string) => {
        if (!s.includes(':')) console.log(`${id}: ${s}`)
      }
      const { item } = await manager.change('install', id, progress)
      assert.equal(item.status, 'installed')
      assert.ok(item.commands.length)
      // A damaged installation can still have a valid receipt and version.
      const scanned = (await manager.list()).find((row) => row.id === id)
      assert.equal(scanned?.status, 'installed', id)
      assert.equal(scanned.version, item.version, id)
      assert.deepEqual(scanned.commands, item.commands, id)
      await manager.change('uninstall', id)
      assert.equal((await manager.list()).find((row) => row.id === id)?.status, 'missing')
      console.log(`${id} ${item.version}: installed, verified and removed`)
    })
  )
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(result.reason.message)
      process.exitCode = 1
    }
  }
  const leftovers = await readdir(join(base, 'lsp'))
  assert.deepEqual(
    leftovers.filter((name) => !name.endsWith('.lock')),
    []
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
