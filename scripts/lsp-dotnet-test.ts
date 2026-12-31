import assert from 'node:assert/strict'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { dotnetServers, installDotnet } from '../src/fork/module/LSP/Dotnet'
import { LspManager } from '../src/fork/module/LSP/Manager'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import { loadIsolated } from './helpers/load-isolated'

const base = await mkdtemp(join(tmpdir(), "FlyEnv .NET's test "))
const dotnet = join(base, 'sdk', 'dotnet')
const exe = process.platform === 'win32' ? '.exe' : ''
const unavailable = createInstaller({ PATH: '' })
const offline = new LspManager(base, unavailable.install, unavailable.requirements)
try {
  const windows = await loadIsolated(
    'src/fork/module/LSP/Dotnet.ts',
    {},
    {
      process: { platform: 'win32' }
    }
  )
  for (const server of dotnetServers) {
    const { id } = server
    const csharp = id === 'csharp-ls'
    const version = csharp ? '0.30.0' : '0.88.3'
    const sdk = csharp ? 11 : 10
    assert.equal(server.language, csharp ? 'C#' : 'F#')
    const shim = id + (process.platform === 'win32' && !csharp ? '.cmd' : exe)
    assert.deepEqual(unavailable.requirements(server).missing, ['dotnet'])
    await assert.rejects(offline.change('install', id), /dotnet/)
    const tool = { packageId: id, version, commands: [id] }
    const result = (data: (typeof tool)[]) => JSON.stringify({ version: 1, data })
    let metadata = result([tool])
    let installedVersion = version
    let omitEntry = false
    let mode = csharp ? 0o644 : 0o755
    const resolved = csharp ? id : id + '.osx-arm64'
    const entry = csharp ? 'LanguageServer.dll' : 'FsAutoComplete' + exe
    const otherEntry = csharp ? 'LanguageServer' + exe : 'FsAutoComplete.dll'
    let selectedEntry = entry
    const folder = csharp ? 'tools/net11.0/any' : 'tools/net10.0/osx-arm64'
    const store = (dir: string) => join(dir, '.store', id, installedVersion)
    const payload = (dir: string) => join(store(dir), resolved, installedVersion, folder, entry)
    const manager = new LspManager(base, (item, dir) =>
      installDotnet(item, dir, dotnet, async (bin, args, env) => {
        assert.equal(bin, dotnet)
        for (const folder of [
          env!.DOTNET_CLI_HOME,
          env!.NUGET_PACKAGES,
          env!.NUGET_HTTP_CACHE_PATH
        ]) {
          assert.equal(dirname(folder!), dirname(dir))
          assert.notEqual(folder, dir)
          if (args[0] === '--version') await mkdir(folder!)
        }
        assert.equal(env!.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH, '0')
        assert.equal(env!.DOTNET_GENERATE_ASPNET_CERTIFICATE, '0')
        if (args[0] === '--version') return `${sdk}.0.100\r\n`
        if (args[1] === 'install') {
          assert.deepEqual(args, [
            'tool',
            'install',
            id,
            '--tool-path',
            dir,
            '--source',
            'https://api.nuget.org/v3/index.json'
          ])
          const root = store(dir)
          const tools = {
            [folder + '/DotnetToolSettings.xml']: {},
            [folder + '/' + entry]: {},
            [folder + '/' + otherEntry]: {}
          }
          const assets = JSON.stringify({
            targets: {
              ['net' + sdk + '.0/osx-arm64']: { [resolved + '/' + installedVersion]: { tools } }
            }
          })
          await mkdir(dirname(payload(dir)), { recursive: true })
          await writeFile(join(root, 'project.assets.json'), csharp ? assets : '{"targets":{}}')
          if (!csharp) await writeFile(join(root, 'project.assets.ridpackage.json'), assets)
          // All alternatives can pass access checks, but only one fits this runner.
          await writeFile(
            join(dirname(payload(dir)), 'DotnetToolSettings.xml'),
            `<DotNetCliTool><Commands><Command Name="${id}" EntryPoint="${selectedEntry}" Runner="${csharp ? 'dotnet' : 'executable'}" /></Commands></DotNetCliTool>`,
            { mode: 0o755 }
          )
          await writeFile(join(dirname(payload(dir)), otherEntry), 'other', { mode: 0o755 })
          if (!omitEntry) await writeFile(payload(dir), metadata, { mode })
          await writeFile(join(dir, shim), 'tool', { mode: 0o755 })
          return ''
        }
        assert.deepEqual(args, ['tool', 'list', '--tool-path', dir, '--format', 'json'])
        return metadata
      })
    )
    const { item } = await manager.change('install', id)
    assert.equal(item.version, version)
    assert.deepEqual(item.commands, [
      { path: join(base, 'lsp', id, shim), args: csharp ? ['server', '--stdio'] : [] }
    ])
    const winServer = (windows.dotnetServers as typeof dotnetServers).find((row) => row.id === id)!
    const winFiles = await winServer.resolveFiles!(version, item.directory)
    assert.equal(winFiles.entries[0], id + (csharp ? '.exe' : '.cmd'))
    for (const invalid of [`${sdk - 1}.0.100`, `${sdk}.invalid`]) {
      await assert.rejects(
        installDotnet(server, base, dotnet, async (_, args) => {
          assert.deepEqual(args, ['--version'])
          return invalid
        }),
        /SDK/
      )
    }
    for (const bad of [
      'untrusted output',
      JSON.stringify({ version: 2, data: [tool] }),
      result([]),
      result([tool, tool]),
      result([{ ...tool, packageId: 'other' }]),
      result([{ ...tool, commands: ['other'] }]),
      result([{ ...tool, version: '../bad' }])
    ]) {
      metadata = bad
      await assert.rejects(manager.change('update', id), /Invalid .NET tool/)
    }
    const original = payload(item.directory)
    installedVersion = '1.0.0'
    metadata = result([{ ...tool, version: installedVersion }])
    const mismatches = ['DotnetToolSettings.xml', otherEntry]
    for (const mismatch of mismatches) {
      selectedEntry = mismatch
      await assert.rejects(manager.change('update', id), /Invalid .NET tool/, mismatch)
    }
    selectedEntry = entry
    omitEntry = true
    await assert.rejects(manager.change('update', id), /ENOENT|Invalid .NET/)
    omitEntry = false
    if (!csharp && process.platform !== 'win32') {
      mode = 0o644
      await assert.rejects(manager.change('update', id), { code: 'EACCES' })
      mode = 0o755
    }
    const before = (await offline.list()).find((row) => row.id === id)!
    assert.equal(before.status, 'installed')
    assert.equal(before.version, version)
    assert.equal(await readFile(original, 'utf8'), result([tool]))
    const updated = await manager.change('update', id)
    assert.equal(updated.item.version, '1.0.0')
    assert.deepEqual(updated.item.commands, item.commands)
    assert.equal(await readFile(payload(item.directory), 'utf8'), metadata)
    assert.equal((await offline.list()).find((row) => row.id === id)?.version, '1.0.0')
    await assert.rejects(
      async () => server.resolveFiles!('../invalid', item.directory),
      /Invalid .NET/
    )
    const live = join(item.directory, '.store')
    const other = join(base, id + '-other')
    await rename(live, other)
    await symlink(other, live, 'junction')
    assert.equal((await offline.list()).find((row) => row.id === id)?.status, 'broken')
    await rm(live)
    await rename(other, live)
    const settings = join(dirname(payload(item.directory)), 'DotnetToolSettings.xml')
    const xml = await readFile(settings, 'utf8')
    for (const bad of [
      xml.replace(/Runner="[^"]+"/, 'Runner="unknown"'),
      xml.replace(entry, '../bad'),
      ...mismatches.map((name) => xml.replace(entry, name))
    ]) {
      await writeFile(settings, bad)
      const invalid = (await offline.list()).find((row) => row.id === id)!
      assert.equal(invalid.status, 'broken')
      assert.deepEqual(invalid.commands, [])
    }
    await writeFile(settings, xml)
    const restored = (await offline.list()).find((row) => row.id === id)!
    assert.equal(restored.status, 'installed')
    assert.deepEqual(restored.commands, item.commands)
    if (!csharp && process.platform !== 'win32') {
      await chmod(payload(item.directory), 0o644)
      const invalid = (await offline.list()).find((row) => row.id === id)!
      assert.equal(invalid.status, 'broken')
      assert.deepEqual(invalid.commands, [])
      await manager.change('update', id)
      assert.deepEqual((await offline.list()).find((row) => row.id === id)?.commands, item.commands)
    }
    await rm(payload(item.directory))
    const damaged = (await offline.list()).find((row) => row.id === id)!
    assert.equal(damaged.status, 'broken')
    assert.equal(damaged.version, installedVersion)
    assert.deepEqual(damaged.commands, [])
    await rm(live, { recursive: true })
    assert.equal((await offline.list()).find((row) => row.id === id)?.status, 'broken')
    await offline.change('uninstall', id)
  }
  assert.deepEqual((await readdir(join(base, 'lsp'))).sort(), [
    '.csharp-ls.lock',
    '.fsautocomplete.lock'
  ])
  console.log(
    'LSP .NET: SDK checks, isolated tools, version verification and offline removal passed'
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
