import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LspManager } from '../src/fork/module/LSP/Manager'
import { loadIsolated } from './helpers/load-isolated'
import { DataRootLease } from '../src/fork/runtime/DataRootLease'
import * as catalog from '../src/fork/module/LSP/Catalog'
import type { ServerSpec } from '../src/fork/module/LSP/Catalog'

const base = await mkdtemp(join(tmpdir(), 'lsp manager '))
const root = join(base, 'lsp')
const outside = join(base, 'outside')
const target = join(root, 'pyright')
const bin = join(
  'node_modules',
  '.bin',
  'pyright-langserver' + (process.platform === 'win32' ? '.cmd' : '')
)
const fixture = async (_item: ServerSpec, dir: string) => {
  await mkdir(join(dir, 'node_modules', '.bin'), { recursive: true })
  await writeFile(join(dir, bin), 'good', { mode: 0o755 })
  return '1.0.0'
}
const manager = new LspManager(base, fixture)
const pyright = async () =>
  (await new LspManager(base, fixture).list()).find((r) => r.id === 'pyright')!
try {
  await mkdir(outside)
  await writeFile(join(outside, 'keep'), 'untouched')
  const rows = await manager.list()
  assert.equal(rows.filter((row) => row.source !== 'sdk').length, 28)
  assert.deepEqual(
    rows
      .filter((row) => row.source === 'sdk')
      .map((row) => row.id)
      .sort(),
    ['dart-language-server', 'deno-lsp', 'sourcekit-lsp']
  )
  const ids = rows.map((row) => row.id)
  assert.equal(
    new Set(ids).size,
    ids.length,
    'IDs must be unique for operation and lease ownership'
  )
  assert.deepEqual(ids.sort(), catalog.catalog.map((item) => item.id).sort())
  assert.equal((await pyright()).status, 'missing')
  assert.deepEqual(await readdir(base), ['outside'])
  for (const bad of ['../outside', '__proto__', 'pyright/..', 'unknown']) {
    await assert.rejects(manager.change('uninstall', bad))
  }
  // A worker that exits while installing must not permanently lock this ID.
  execFileSync(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
    import { LspManager } from './src/fork/module/LSP/Manager.ts'
    const manager = new LspManager(process.argv[1], async () => process.exit(0))
    await manager.change('install','pyright')
  `,
    base
  ])
  await manager.change('install', 'pyright')
  assert.equal((await pyright()).version, '1.0.0')
  assert.equal((await pyright()).commands[0].path, join(target, bin))
  assert.deepEqual((await pyright()).commands[0].args, ['--stdio'])
  await assert.rejects(manager.change('install', 'pyright'))
  await assert.rejects(new LspManager(base, async () => '2.0.0').change('update', 'pyright'))
  const emptyUpdate = new LspManager(base, async (item, dir) => {
    await fixture(item, dir)
    await fs.truncate(join(dir, bin))
    return '2.0.0'
  })
  await assert.rejects(emptyUpdate.change('update', 'pyright'), /Invalid LSP entry/)
  assert.equal((await pyright()).version, '1.0.0')
  assert.equal(await readFile(join(target, bin), 'utf8'), 'good')
  await fs.truncate(join(target, bin))
  const empty = await pyright()
  assert.equal(empty.status, 'broken')
  assert.deepEqual(empty.commands, [])
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const updating = new LspManager(base, async (item, dir) => {
    entered.resolve()
    await gate.promise
    await fixture(item, dir)
    return '2.0.0'
  }).change('update', 'pyright')
  await entered.promise
  await assert.rejects(manager.change('uninstall', 'pyright'))
  gate.resolve()
  await updating
  assert.equal((await pyright()).version, '2.0.0')
  assert.equal((await pyright()).status, 'installed')
  const record = join(target, '.flyenv-lsp.json')
  const receipt = await readFile(record, 'utf8')
  await writeFile(record, JSON.stringify({ ...JSON.parse(receipt), id: 'gopls' }))
  await assert.rejects(manager.change('uninstall', 'pyright'))
  assert.equal((await pyright()).status, 'unknown')
  await writeFile(record, receipt)
  // A failed recursive removal must not strand the remaining files as unowned.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const blocked = join(target, 'node_modules', '.bin')
    await chmod(blocked, 0o555)
    try {
      await assert.rejects(manager.change('uninstall', 'pyright'), { code: 'EACCES' })
      assert.equal((await pyright()).version, '2.0.0')
      assert.equal(await readFile(record, 'utf8'), receipt)
    } finally {
      await chmod(blocked, 0o755)
    }
    await manager.change('uninstall', 'pyright')
    assert.equal((await pyright()).status, 'missing')
    await manager.change('install', 'pyright')
  }
  await rm(join(target, bin))
  assert.equal((await pyright()).status, 'broken')
  if (process.platform !== 'win32') {
    await symlink(join(outside, 'keep'), join(target, bin))
    assert.equal((await pyright()).status, 'broken')
  }
  // Simulate a directory still held open after its payload has been removed.
  // Only the final directory operation fails; receipt and lease I/O are real.
  const busy = () => {
    throw Object.assign(new Error('Directory in use'), { code: 'EBUSY' })
  }
  const { LspManager: BusyManager } = await loadIsolated('src/fork/module/LSP/Manager.ts', {
    './Catalog': catalog,
    '../../runtime/DataRootLease': { DataRootLease },
    'node:fs/promises': { ...fs, rename: busy, rmdir: busy }
  })
  const prior = await readFile(record, 'utf8')
  await assert.rejects(new BusyManager(base, fixture).change('uninstall', 'pyright'), {
    code: 'EBUSY'
  })
  assert.equal((await pyright()).status, 'broken')
  assert.equal(await readFile(record, 'utf8'), prior)
  await manager.change('uninstall', 'pyright')
  assert.equal((await pyright()).status, 'missing')
  await mkdir(target)
  await writeFile(join(target, 'keep'), 'foreign')
  assert.equal((await pyright()).status, 'unknown')
  for (const action of ['install', 'update', 'uninstall'] as const)
    await assert.rejects(manager.change(action, 'pyright'))
  assert.equal(await readFile(join(target, 'keep'), 'utf8'), 'foreign')
  await rm(target, { recursive: true })
  await symlink(outside, target, 'junction')
  assert.equal((await pyright()).status, 'unknown')
  await assert.rejects(manager.change('uninstall', 'pyright'))
  assert.equal((await manager.list()).find((r) => r.id === 'gopls')?.status, 'missing')
  await rm(root, { recursive: true })
  await symlink(outside, root, 'junction')
  await assert.rejects(manager.list())
  await assert.rejects(manager.change('install', 'pyright'))
  assert.deepEqual(await readdir(outside), ['keep'])
  assert.equal(await readFile(join(outside, 'keep'), 'utf8'), 'untouched')
  console.log(
    'LSP manager: isolation, ownership, failed update, concurrency, restart and uninstall passed'
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
