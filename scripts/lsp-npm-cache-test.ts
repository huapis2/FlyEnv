import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import compressing from 'compressing'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import { LspManager } from '../src/fork/module/LSP/Manager'

const base = await mkdtemp(join(tmpdir(), 'lsp npm cache '))
const id = 'intelephense'
const root = join(base, 'lsp')
const blocked = join(base, 'not a cache directory')
const pkg = { name: id, version: '1.2.3', bin: { intelephense: 'cli.js' } }
const tar = new compressing.tgz.Stream()
tar.addEntry(Buffer.from(JSON.stringify(pkg)), { relativePath: 'package/package.json' })
tar.addEntry(Buffer.from('#!/usr/bin/env node\n'), { relativePath: 'package/cli.js' })
const archive = await buffer(tar)
let registry = ''
let fail = false
const server = createServer((req, res) => {
  if (!fail && req.url === '/intelephense') {
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        name: id,
        'dist-tags': { latest: pkg.version },
        versions: {
          [pkg.version]: { ...pkg, dist: { tarball: registry + 'package.tgz' } }
        }
      })
    )
  } else if (!fail && req.url === '/package.tgz') res.end(archive)
  else res.writeHead(404).end('{}')
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  registry = `http://127.0.0.1:${address.port}/`
  await writeFile(blocked, 'leave intact')
  const installer = createInstaller({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: base,
    USERPROFILE: base,
    npm_config_userconfig: join(base, 'empty.npmrc'),
    npm_config_cache: blocked,
    npm_config_registry: registry,
    npm_config_fetch_retries: '0',
    npm_config_update_notifier: 'false'
  })
  const manager = new LspManager(base, installer.install, installer.requirements)
  for (const action of ['install', 'update'] as const) {
    const result = await manager.change(action, id)
    assert.equal(result.item.version, pkg.version)
    assert.deepEqual(result.warnings, [])
    assert.deepEqual((await readdir(root)).sort(), ['.intelephense.lock', id])
    assert.deepEqual((await readdir(join(root, id))).sort(), [
      '.flyenv-lsp.json',
      'node_modules',
      'package.json'
    ])
  }
  fail = true
  await assert.rejects(manager.change('update', id), /installation failed \(E404\)/)
  const current = (await manager.list()).find((row) => row.id === id)!
  assert.equal(current.status, 'installed')
  assert.equal(current.version, pkg.version)
  assert.deepEqual((await readdir(root)).sort(), ['.intelephense.lock', id])
  assert.equal(await readFile(blocked, 'utf8'), 'leave intact')
  console.log('LSP npm: isolated install/update cache, cleanup and failed update retention passed')
} finally {
  server.close()
  await rm(base, { recursive: true, force: true })
}
