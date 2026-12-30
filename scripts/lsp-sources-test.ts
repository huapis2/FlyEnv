import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { gzipSync } from 'node:zlib'
import compressing from 'compressing'
import { catalog, assetName } from '../src/fork/module/LSP/Catalog'
import {
  extractArchive,
  latestMilestone,
  releaseAsset,
  verifyDigest
} from '../src/fork/module/LSP/Releases'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import { LspManager } from '../src/fork/module/LSP/Manager'

assert.equal(
  assetName('rust-analyzer', '1', 'darwin', 'arm64'),
  'rust-analyzer-aarch64-apple-darwin.gz'
)
assert.equal(
  assetName('rust-analyzer', '1', 'win32', 'x64'),
  'rust-analyzer-x86_64-pc-windows-msvc.zip'
)
assert.equal(assetName('clangd', '20.1.0', 'linux', 'x64'), 'clangd-linux-20.1.0.zip')
assert.equal(assetName('clangd', '1', 'linux', 'arm64'), undefined)
assert.equal(
  assetName('lua-language-server', '3.1.0', 'linux', 'arm64'),
  'lua-language-server-3.1.0-linux-arm64.tar.gz'
)
assert.equal(assetName('lua-language-server', '1', 'win32', 'arm64'), undefined)
assert.equal(
  latestMilestone(
    `href='/jdtls/milestones/1.9.0' href='/jdtls/milestones/1.60.0' href='/jdtls/milestones/0.70.0'`
  ),
  '1.60.0'
)
assert.throws(() => latestMilestone('bad data'))
const rust = catalog.find((x) => x.id === 'rust-analyzer')!
const asset = {
  name: assetName(rust.id, '1', process.platform, process.arch),
  digest: 'sha256:' + 'a'.repeat(64)
}
assert.throws(() => releaseAsset(rust, { tag_name: '1', assets: [{ ...asset, digest: '' }] }))
assert.throws(() => releaseAsset(rust, { tag_name: '../2', assets: [asset] }))
assert.match(
  releaseAsset(rust, { tag_name: '1', assets: [asset] }).url,
  /^https:\/\/github.com\/rust-lang\/rust-analyzer\/releases\/download\/1\//
)
const base = await mkdtemp(join(tmpdir(), 'lsp sources '))
try {
  const dir = join(base, 'output')
  await mkdir(dir)
  const archive = join(base, 'test.zip')
  const contents = Buffer.from('executable')
  const zip = new compressing.zip.Stream()
  zip.addEntry(contents, { relativePath: 'bin/example' })
  await pipeline(zip, createWriteStream(archive))
  await verifyDigest(
    archive,
    createHash('sha256')
      .update(await readFile(archive))
      .digest('hex')
  )
  await assert.rejects(verifyDigest(archive, '0'.repeat(64)))
  await extractArchive(archive, dir)
  assert.equal(await readFile(join(dir, 'bin/example'), 'utf8'), 'executable')
  // Mutate directory and local filenames without changing the ZIP layout.
  const unsafe = Buffer.from(
    (await readFile(archive)).toString('latin1').replaceAll('bin/example', '../escape00'),
    'latin1'
  )
  await writeFile(archive, unsafe)
  await assert.rejects(extractArchive(archive, dir))
  await assert.rejects(readFile(join(base, 'escape00')))
  const tgz = new compressing.tgz.Stream()
  tgz.addEntry(contents, { relativePath: 'bin/another', size: contents.length })
  const tar = join(base, 'test.tar.gz')
  await pipeline(tgz, createWriteStream(tar))
  await extractArchive(tar, dir)
  assert.equal(await readFile(join(dir, 'bin/another'), 'utf8'), 'executable')
  const gz = join(base, 'rust.gz')
  await writeFile(gz, gzipSync(contents))
  await extractArchive(gz, dir)
  assert.equal(await readFile(join(dir, 'rust-analyzer'), 'utf8'), 'executable')
  const missing = createInstaller({ PATH: '' })
  const manager = new LspManager(base, missing.install, missing.requirements)
  const row = (await manager.list()).find((r) => r.id === 'pyright')!
  assert.ok(row.missing.includes('npm'))
  await assert.rejects(manager.change('install', row.id), /npm/)
  assert.equal((await manager.list()).find((r) => r.id === 'pyright')?.status, 'missing')
  console.log(
    'LSP sources: platform, integrity, ZIP traversal, tar.gz, gzip and missing runtime passed'
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
