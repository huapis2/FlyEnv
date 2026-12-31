import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import axios from 'axios'
import compressing from 'compressing'
import { catalog, assetName } from '../src/fork/module/LSP/Catalog'
import {
  extractArchive,
  extractZls,
  kotlinAsset,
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
const tag = 'kotlin-lsp/v1.2.3'
for (const [platform, arch, kotlin, zig] of [
  ['darwin', 'arm64', 'kotlin-server-1.2.3-aarch64.sit', 'zls-aarch64-macos.tar.xz'],
  ['darwin', 'x64', 'kotlin-server-1.2.3.sit', 'zls-x86_64-macos.tar.xz'],
  ['linux', 'arm64', 'kotlin-server-1.2.3-aarch64.tar.gz', 'zls-aarch64-linux.tar.xz'],
  ['linux', 'x64', 'kotlin-server-1.2.3.tar.gz', 'zls-x86_64-linux.tar.xz'],
  ['win32', 'arm64', 'kotlin-server-1.2.3-aarch64.win.zip', 'zls-aarch64-windows.zip'],
  ['win32', 'x64', 'kotlin-server-1.2.3.win.zip', 'zls-x86_64-windows.zip']
]) {
  assert.deepEqual(kotlinAsset(tag, platform, arch), {
    version: '1.2.3',
    name: kotlin,
    url: 'https://download.jetbrains.com/language-server/kotlin-server/1.2.3/' + kotlin
  })
  assert.equal(assetName('zls', '1.2.3', platform, arch), zig)
}
assert.throws(() => kotlinAsset('kotlin-lsp/v1.2.3/other', 'linux', 'x64'))
assert.throws(() => kotlinAsset(tag, 'linux', 'ia32'))
assert.equal(assetName('zls', '1.2.3', 'linux', 'ia32'), undefined)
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
async function checkKotlinArchives() {
  const { name, url } = kotlinAsset(tag, process.platform, process.arch)
  for (const [platform, path] of [
    ['darwin', 'kotlin-server/bin/intellij-server'],
    ['linux', 'kotlin-server/bin/intellij-server'],
    ['win32', 'bin/intellij-server.exe']
  ]) {
    const output = join(base, platform)
    const file = join(base, kotlinAsset(tag, platform, process.arch).name)
    const archive =
      platform === 'linux' ? new compressing.tgz.Stream() : new compressing.zip.Stream()
    archive.addEntry(Buffer.from('launcher'), { relativePath: path })
    if (platform === 'darwin') {
      const link = {
        relativePath: 'kotlin-server/jbr/Contents/Home/legal/java.xml/LICENSE',
        mode: 0o120777
      }
      archive.addEntry(Buffer.from('../java.base/LICENSE'), link)
    }
    await pipeline(archive, createWriteStream(file))
    await extractArchive(file, output, 'kotlin-lsp')
    const launcher = platform === 'win32' ? 'intellij-server.exe' : 'intellij-server'
    assert.equal(await readFile(join(output, 'bin', launcher), 'utf8'), 'launcher')
    if (platform === 'darwin') assert.deepEqual(await readdir(output), ['bin'])
  }
  const payload = await readFile(join(base, name))
  const hash = createHash('sha256').update(payload).digest('hex')
  const original = axios.defaults.adapter
  let checksum = hash + ' *' + name + '\n'
  try {
    axios.defaults.adapter = async (config) => {
      let data: unknown
      if (config.url === 'https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest')
        data = { tag_name: tag, assets: [{ name: 'editor.vsix' }] }
      else if (config.url === url + '.sha256') data = checksum
      else if (config.url === url) data = Readable.from([payload])
      else assert.fail('Unexpected Kotlin URL')
      return { config, data, status: 200, statusText: 'OK', headers: {} }
    }
    const installer = createInstaller({ PATH: '' })
    const manager = new LspManager(base, installer.install, installer.requirements)
    const { item } = await manager.change('install', 'kotlin-lsp')
    assert.equal(item.version, '1.2.3')
    assert.deepEqual(item.commands[0].args, ['--stdio'])
    checksum = hash + '  other.zip'
    await assert.rejects(manager.change('update', item.id), /Invalid Kotlin checksum/)
    checksum = '0'.repeat(64) + '  ' + name
    await assert.rejects(manager.change('update', item.id), /checksum mismatch/)
    assert.equal(await readFile(item.commands[0].path, 'utf8'), 'launcher')
    await manager.change('uninstall', item.id)
  } finally {
    axios.defaults.adapter = original
  }
}
async function checkZlsArchive() {
  const output = join(base, 'zig')
  await mkdir(output)
  const payload = Buffer.from([0, 255, 2, 128])
  const zip = new compressing.zip.Stream()
  zip.addEntry(payload, { relativePath: 'zls.exe' })
  const windows = join(base, 'zls-x86_64-windows.zip')
  await pipeline(zip, createWriteStream(windows))
  await extractArchive(windows, output, 'zls')
  assert.deepEqual(await readFile(join(output, 'zls.exe')), payload)
  if (process.platform === 'win32') return
  const archive = join(base, 'zls.tar.xz')
  await assert.rejects(extractZls(archive, output), /Missing tar/)
  const tools = await realpath(base)
  const tar = join(tools, 'tar')
  // Multi-call binaries dispatch by argv[0]. GNU tar can need xz from the same PATH.
  await writeFile(
    join(tools, 'dispatcher'),
    '#!/bin/sh\n[ "$(command -v tar)" = "$0" ] || exit 1\nPATH=${PATH#*:}\nexec tar "$@"\n',
    { mode: 0o755 }
  )
  await symlink('dispatcher', tar)
  const path = [tools, process.env.PATH].join(delimiter)
  await writeFile(join(base, 'zls'), payload)
  await writeFile(join(base, 'other'), 'ignored')
  let flags = '-cJf'
  const pack = (...entries: string[]) =>
    promisify(execFile)('tar', [flags, archive, '-C', base, ...entries])
  try {
    await pack('zls', 'other')
  } catch (error) {
    if (!/xz/i.test((error as { stderr: string }).stderr)) throw error
    // Minimal GNU tar environments may lack xz. Still check PATH and member selection.
    console.log('Skipping XZ compression because tar lacks xz support')
    flags = '-cf'
    await pack('zls', 'other')
  }
  await extractZls(archive, output, tar, path)
  assert.deepEqual((await readdir(output)).sort(), ['zls', 'zls.exe'])
  assert.deepEqual(await readFile(join(output, 'zls')), payload)

  const name = assetName('zls', '1.0.0', process.platform, process.arch)!
  const original = axios.defaults.adapter
  let version = '1.0.0'
  try {
    axios.defaults.adapter = async (config) => {
      const bytes = await readFile(archive)
      const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
      let data: unknown
      if (config.url === 'https://api.github.com/repos/zigtools/zls/releases/latest')
        data = { tag_name: version, assets: [{ name, digest }] }
      else if (
        config.url === `https://github.com/zigtools/zls/releases/download/${version}/${name}`
      )
        data = Readable.from([bytes])
      else assert.fail('Unexpected ZLS URL')
      return { config, data, status: 200, statusText: 'OK', headers: {} }
    }
    const installer = createInstaller({ PATH: path })
    const manager = new LspManager(base, installer.install, installer.requirements)
    const { item } = await manager.change('install', 'zls')
    assert.equal(item.version, '1.0.0')
    version = '1.1.0'
    const second = join(base, 'second')
    await mkdir(second)
    await writeFile(join(second, 'zls'), 'duplicate')
    await pack('zls', '-C', second, 'zls')
    await assert.rejects(manager.change('update', 'zls'), /Invalid zls archive/)
    await rm(join(base, 'zls'))
    await mkdir(join(base, 'zls'))
    await writeFile(join(base, 'zls', 'other'), 'unrelated')
    await pack('zls')
    await assert.rejects(manager.change('update', 'zls'), /Invalid zls archive/)
    assert.equal((await manager.list()).find((row) => row.id === item.id)?.version, item.version)
    assert.deepEqual(await readFile(item.commands[0].path), payload)
    await manager.change('uninstall', item.id)
  } finally {
    axios.defaults.adapter = original
  }
  await writeFile(archive, 'corrupt archive')
  await assert.rejects(extractZls(archive, output, tar, path), /Cannot unpack zls/)
  assert.deepEqual(await readFile(join(output, 'zls')), payload)
}
try {
  await checkZlsArchive()
  await checkKotlinArchives()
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
  if (process.platform !== 'win32') await assert.rejects(manager.change('install', 'zls'), /tar/)
  const row = (await manager.list()).find((r) => r.id === 'pyright')!
  assert.ok(row.missing.includes('npm'))
  await assert.rejects(manager.change('install', row.id), /npm/)
  assert.equal((await manager.list()).find((r) => r.id === 'pyright')?.status, 'missing')
  console.log(
    'LSP sources: Kotlin, ZLS, platform, integrity, safe extraction and missing runtime passed'
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
