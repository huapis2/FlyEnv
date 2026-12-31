import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { LspController, type Response } from '../src/render/components/LSP/Operation'
import type { LspItem } from '../src/fork/module/LSP/Catalog'

const row: LspItem = {
  id: 'pyright',
  language: 'Python',
  name: 'Pyright',
  source: 'npm',
  directory: '/sandbox/lsp/pyright',
  commands: [],
  status: 'missing',
  requires: ['node', 'npm'],
  missing: [],
  unsupported: false
}
const installed: LspItem = { ...row, status: 'installed', version: '1.0.1' }
const listeners = new Map<string, (key: string, r: Response) => void>()
const notices: string[] = []
const errors: string[] = []
let sent = 0
const controller = reactive(
  new LspController({
    send(method, id) {
      const key = `${method}-${id ?? ''}-${++sent}`
      return {
        key,
        then: (cb) => {
          listeners.set(key, cb)
        }
      }
    },
    off(key) {
      listeners.delete(key)
    },
    notice(kind, name, detail) {
      if (kind === 'error') errors.push(`${name}: ${detail}`)
      notices.push(kind)
      if (kind === 'success') throw new Error('notice failed')
    }
  })
)
const reply = (key: string, response: Response) => {
  assert.ok(listeners.has(key), `missing listener ${key}`)
  listeners.get(key)!(key, response)
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
const first = controller.refresh()
reply('list--1', { code: 0, data: [row] })
await first
const stale = controller.refresh()
const pending = controller.change('install', controller.items[0])
await controller.change('install', row)
assert.equal(sent, 3)
reply('install-pyright-3', { code: 200, msg: 'download:25' })
assert.equal(controller.operations.pyright.active, true)
assert.equal(controller.operations.pyright.percent, 25)
reply('install-pyright-3', { code: 200, msg: 'verify' })
assert.equal(controller.operations.pyright.active, true)
reply('install-pyright-3', { code: 0, data: { item: installed, warnings: [] } })
await tick()
assert.equal(controller.items[0].status, 'installed')
assert.equal(controller.operations.pyright.active, false)
reply('list--2', { code: 0, data: [row] })
await stale
assert.equal(controller.items[0].status, 'installed')
reply('list--4', { code: 1, msg: 'scan denied' })
await pending
assert.equal(controller.items[0].version, '1.0.1')
assert.equal(controller.error, 'scan denied')
assert.ok(notices.includes('success'))
assert.equal(listeners.size, 0)
const failure = controller.change('update', installed)
reply('update-pyright-5', { code: 1, msg: 'offline' })
await tick()
reply('list--6', { code: 0, data: [installed] })
await failure
assert.equal(controller.operations.pyright.error, 'offline')
assert.equal(controller.operations.pyright.active, false)
const retry = controller.change('update', installed)
reply('update-pyright-7', { code: 1, msg: 'Fork process exited', outcome: 'unknown' })
await tick()
assert.equal(controller.operations.pyright.unknown, true)
reply('list--8', { code: 0, data: [installed] })
await retry
assert.equal(sent, 8)
assert.equal(controller.error, '')
assert.equal(listeners.size, 0)
const remove = controller.change('uninstall', installed)
reply('uninstall-pyright-9', { code: 0, data: { item: row, warnings: ['old backup retained'] } })
await tick()
reply('list--10', { code: 0, data: [row] })
await remove
assert.equal(controller.items[0].status, 'missing')
assert.ok(notices.includes('warning'))
assert.equal(listeners.size, 0)
const php = { ...row, id: 'intelephense', name: 'Intelephense' }
const conflict = controller.change('install', php)
reply('install-intelephense-11', {
  code: 1,
  msg: 'Error: Intelephense: installation failed (EEXIST)'
})
await tick()
reply('list--12', { code: 0, data: [php] })
await conflict
assert.equal(errors.at(-1), 'Intelephense: installation failed (EEXIST)')
assert.equal(controller.operations.intelephense.error, 'installation failed (EEXIST)')
assert.equal(listeners.size, 0)
// Neither stale metadata nor a missing dependency hint may enable SDK mutations.
const sdk: LspItem = { ...row, source: 'sdk', id: 'deno-lsp' }
const before = sent
for (const action of ['install', 'update', 'uninstall'] as const) {
  const request = controller.change(action, action === 'install' ? sdk : { ...sdk, version: '1' })
  assert.equal(sent, before, 'An external command must never start mutation IPC')
  await request
}
assert.equal(controller.operations[sdk.id], undefined)
for (const [source, id] of [
  ['gem', 'ruby-lsp'],
  ['dotnet', 'csharp-ls']
] as const) {
  const item = { ...row, id, source }
  const install = controller.change('install', item)
  const key = `install-${id}-${sent}`
  reply(key, { code: 200, msg: source })
  assert.deepEqual(controller.operations[id].stages, [source])
  assert.ok(controller.operations[id].active)
  await controller.change('install', item)
  assert.equal(listeners.size, 1)
  const result = { ...item, status: 'installed', version: '1.0.0' }
  reply(key, { code: 0, data: { item: result, warnings: [] } })
  await tick()
  reply(`list--${sent}`, { code: 0, data: [result] })
  await install
  assert.equal(controller.operations[id].active, false)
  assert.equal(listeners.size, 0)
}
console.log(
  'LSP controller: progress, re-entry, duplicates, stale scans, unknown result, retry and cleanup passed'
)
