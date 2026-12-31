import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadIsolated } from './helpers/load-isolated'
import * as catalog from '../src/fork/module/LSP/Catalog'
import { DataRootLease } from '../src/fork/runtime/DataRootLease'
import { LspManager } from '../src/fork/module/LSP/Manager'

const fixture = (version: string) => async (server: catalog.ServerSpec, dir: string) => {
  await fs.writeFile(join(dir, server.entries[0]), version, { mode: 0o755 })
  return version
}

if (process.argv[2] === 'worker') {
  const { LspManager: Interrupted } = await loadIsolated('src/fork/module/LSP/Manager.ts', {
    './Catalog': catalog,
    '../../runtime/DataRootLease': { DataRootLease },
    'node:fs/promises': {
      ...fs,
      rename: async (source: string, target: string) => {
        await fs.rename(source, target)
        if (basename(target) === process.argv[4]) process.exit(65)
      }
    }
  })
  await new Interrupted(process.argv[3], fixture('2.0.0')).change('update', 'gopls')
} else {
  const base = await fs.mkdtemp(join(tmpdir(), 'flyenv lsp recovery '))
  const root = join(base, 'lsp')
  const target = join(root, 'gopls')
  const restart = () => new LspManager(base, fixture('3.0.0'))
  const scan = async () => (await restart().list()).find((item) => item.id === 'gopls')!
  const crashAfter = (step: string) => {
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(import.meta.url), 'worker', base, step],
      { timeout: 10000 }
    )
    assert.equal(child.status, 65, child.stderr?.toString())
  }
  try {
    const first = await new LspManager(base, fixture('1.0.0')).change('install', 'gopls')
    const entry = first.item.commands[0].path
    crashAfter('old')
    const lease = await DataRootLease.acquire(join(root, '.gopls.lock'))
    try {
      assert.equal((await scan()).status, 'unknown')
      await assert.rejects(fs.stat(target), { code: 'ENOENT' })
    } finally {
      await lease.release()
    }
    const journal = join(root, '.gopls.lock', 'update.json')
    const record = JSON.parse(await fs.readFile(journal, 'utf8'))
    // Journals from before repair state was recorded require an intact backup.
    delete record.previousStatus
    await fs.writeFile(journal, JSON.stringify(record))
    const saved = join(root, record.stage, 'old', basename(entry))
    await fs.rename(saved, join(base, 'saved'))
    assert.equal((await scan()).status, 'unknown')
    await assert.rejects(fs.stat(target), { code: 'ENOENT' })
    await fs.rename(join(base, 'saved'), saved)
    const receipt = join(root, record.stage, 'old', '.flyenv-lsp.json')
    const original = await fs.readFile(receipt, 'utf8')
    await fs.writeFile(receipt, JSON.stringify({ ...JSON.parse(original), id: 'pyright' }))
    assert.equal((await scan()).status, 'unknown')
    await assert.rejects(fs.stat(target), { code: 'ENOENT' })
    await fs.writeFile(receipt, original)
    const { LspManager: CleanupFailure } = await loadIsolated('src/fork/module/LSP/Manager.ts', {
      './Catalog': catalog,
      '../../runtime/DataRootLease': { DataRootLease },
      'node:fs/promises': {
        ...fs,
        rm: async () => {
          throw new Error('cleanup unavailable')
        }
      }
    })
    const recovered = await new CleanupFailure(base, fixture('3.0.0')).list()
    assert.equal(recovered.find((item: catalog.LspItem) => item.id === 'gopls').status, 'installed')
    assert.equal((await scan()).version, '1.0.0')
    assert.equal(await fs.readFile(entry, 'utf8'), '1.0.0')
    crashAfter('gopls')
    assert.equal((await scan()).version, '2.0.0')
    assert.equal(await fs.readFile(entry, 'utf8'), '2.0.0')
    crashAfter('old')
    await fs.mkdir(target)
    await fs.writeFile(join(target, 'foreign'), 'keep')
    assert.equal((await scan()).status, 'unknown')
    await assert.rejects(restart().change('install', 'gopls'))
    assert.equal(await fs.readFile(join(target, 'foreign'), 'utf8'), 'keep')
    await fs.rename(target, join(base, 'foreign'))
    await assert.rejects(restart().change('install', 'gopls'))
    assert.equal((await scan()).version, '2.0.0')
    // An interrupted repair must restore the owned, already broken installation.
    await fs.rm(entry)
    assert.equal((await scan()).status, 'broken')
    crashAfter('old')
    const restored = await scan()
    assert.equal(restored.status, 'broken')
    assert.equal(restored.version, '2.0.0')
    assert.deepEqual(restored.commands, [])
    await assert.rejects(fs.stat(journal), { code: 'ENOENT' })
    await restart().change('update', 'gopls')
    assert.equal((await scan()).status, 'installed')
    assert.equal(await fs.readFile(entry, 'utf8'), '3.0.0')
    await restart().change('uninstall', 'gopls')
    assert.equal((await scan()).status, 'missing')
    console.log(
      'LSP update: worker interruption, lease, rollback, commit and foreign directories passed'
    )
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
}
