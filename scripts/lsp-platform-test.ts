import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { release, tmpdir } from 'node:os'
import { delimiter, dirname, join, win32 } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { compileScript, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { LspItem, ServerSpec } from '../src/fork/module/LSP/Catalog'
import { LspManager } from '../src/fork/module/LSP/Manager'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import lsp from '../src/fork/module/LSP'
import { EnvSyncCoordinator } from '../src/main/core/EnvSyncCoordinator'
import { LspController } from '../src/render/components/LSP/Operation'
import EnvSync from '../src/shared/EnvSync'
import { loadIsolated } from './helpers/load-isolated'

const windows = process.platform === 'win32'
const run = promisify(execFile)
const electron = createRequire(import.meta.url)('electron/package.json').version
console.log(
  `LSP platform: ${process.platform} ${release()} ${process.arch}, Node ${process.version}, Electron package ${electron}`
)
const base = await mkdtemp(join(tmpdir(), "FlyEnv LSP's test "))
const id = 'pyright'
const bin = join('node_modules', '.bin', `pyright-langserver${windows ? '.cmd' : ''}`)
const script = (version: string) =>
  windows ? `@echo ${version} %1\r\n` : `#!/bin/sh\nprintf '%s %s\\n' '${version}' "$1"\n`
const fixture = (version: string) => async (_server: ServerSpec, dir: string) => {
  const path = join(dir, bin)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, script(version), { mode: 0o755 })
  return version
}

// Exercise the actual SFC's template and copy handlers without changing the system clipboard.
async function loadLauncher({ items, detected }: Awaited<ReturnType<typeof checkToolchains>>) {
  const compilerOptions = { isCustomElement: (tag: string) => tag.startsWith('el-') }
  const { descriptor } = parse(await readFile('src/render/components/LSP/Index.vue', 'utf8'), {
    templateParseOptions: compilerOptions
  })
  const source = join(base, 'page.ts')
  let copied = ''
  const controller = { items, operations: {} }
  const mocks = {
    vue: { ...vue, onMounted() {} },
    '@element-plus/icons-vue': {},
    'element-plus': { ElMessage: { success() {}, error: assert.fail } },
    '@/util/NodeFn': { clipboard: { writeText: (text: string) => (copied = text) } },
    '@lang/index': { I18nT: (key: string) => key },
    './Controller': controller
  }
  await writeFile(source, compileScript(descriptor, { id: 'lsp-platform' }).content)
  const { default: page } = await loadIsolated(source, mocks)
  const { command, copy, query, filter, rows, counts } = page.setup({}, { expose() {} })
  assert.equal(counts.value.all, 31)
  assert.equal(counts.value.installed, 2)
  assert.equal(counts.value.missing, 29)
  query.value = '  fLuTTeR '
  assert.equal(counts.value.all, 1)
  filter.value = 'installed'
  assert.equal(rows.value[0]?.id, 'dart-language-server')
  assert.match(command(rows.value[0].commands[0]), / language-server --protocol=lsp$/)
  query.value = 'Swift'
  assert.equal(rows.value[0]?.id, 'sourcekit-lsp')
  query.value = 'deno'
  filter.value = 'missing'
  assert.equal(rows.value[0]?.id, 'deno-lsp')
  filter.value = 'all'
  query.value = 'Dart Analysis Server'
  assert.equal(rows.value[0]?.id, 'dart-language-server')
  query.value = 'dockerfile-language-server-nodejs'
  assert.equal(rows.value[0]?.id, 'dockerfile-language-server-nodejs')
  for (const [language, server] of [
    ['c#', 'csharp-ls'],
    ['F#', 'fsautocomplete'],
    ['ruby', 'ruby-lsp'],
    ['zig', 'zls'],
    ['kotlin', 'kotlin-lsp']
  ]) {
    query.value = language
    assert.equal(rows.value[0]?.id, server)
  }
  const search = (text: string) => {
    query.value = text
    return Array.from(rows.value, (row: LspItem) => row.id)
  }
  const originalOrder = items.map((item) => item.id)
  for (const item of items) {
    for (const term of [item.name, item.id, item.language, ...item.language.split(' / ')]) {
      assert.ok(search(term).includes(item.id), `${term} must find ${item.id}`)
    }
  }
  assert.deepEqual(search('C/C++'), ['clangd'])
  assert.deepEqual(search('Ｃ＋＋ ／ Ｃ'), ['clangd'])
  assert.deepEqual(search('C＃'), ['csharp-ls'])
  assert.deepEqual(search('HTML/JSON'), ['vscode-langservers-extracted'])
  assert.deepEqual(search('JavaScript/TypeScript'), ['typescript-language-server', 'deno-lsp'])
  assert.deepEqual({ ...counts.value }, { all: 2, installed: 0, missing: 2 })
  assert.deepEqual(search('C/C#'), [])
  assert.deepEqual(search(' / '), [])
  assert.deepEqual(search('  kOtLiN   LSP  '), ['kotlin-lsp'])
  assert.deepEqual(search('SourceKit Swift'), ['sourcekit-lsp'])
  assert.deepEqual(search('Objective-C'), ['sourcekit-lsp'])
  assert.deepEqual(search('C++ C#'), [])
  assert.deepEqual(search('Java'), ['jdtls', 'typescript-language-server', 'deno-lsp'])
  assert.equal(search('C')[0], 'clangd')
  assert.deepEqual(search('   '), originalOrder)
  const template = compileScript(descriptor, {
    id: 'lsp-platform',
    inlineTemplate: true,
    templateOptions: { compilerOptions }
  })
  await writeFile(source, template.content)
  const { default: view } = await loadIsolated(source, mocks)
  const render = async (row: LspItem) => {
    controller.items = [row]
    const app = vue.createSSRApp(view)
    app.directive('loading', {})
    const html = await renderToString(app)
    assert.ok(html.includes(`data-server="${row.id}"`))
    return html
  }
  const managed = items.filter((row) => row.source !== 'sdk')
  assert.equal(managed.length, 28)
  for (const row of managed) {
    assert.match(await render(row), /base\.install/, row.id)
    const installed = await render({ ...row, status: 'installed', version: '1.0.0' })
    assert.match(installed, /lsp\.update/, row.id)
    assert.match(installed, /common\.action\.uninstall/, row.id)
    const broken = await render({ ...row, status: 'broken', version: '1.0.0' })
    assert.match(broken, /lsp\.repair/, row.id)
    assert.match(broken, /common\.action\.uninstall/, row.id)
    assert.doesNotMatch(broken, /lsp\.copyCommand/, row.id)
  }
  for (const row of detected) {
    const available = await render(row)
    const missing = await render({ ...row, status: 'missing', commands: [], missing: row.requires })
    for (const html of [available, missing]) {
      assert.equal(
        /base\.install|lsp\.(update|repair)|common\.action\.uninstall/.test(html),
        false,
        row.id
      )
    }
    assert.match(available, /lsp\.details/)
    assert.match(available, /lsp\.copyCommand/)
    assert.doesNotMatch(available, /lsp\.needToolchain/)
    assert.match(missing, /lsp\.needToolchain/)
    assert.doesNotMatch(missing, /lsp\.details/)
  }
  return async (row: LspItem, version: string) => {
    assert.equal(row.status, 'installed')
    assert.equal(row.version, version)
    const [entry] = row.commands
    await copy(entry.path)
    assert.equal(copied, join(row.directory, bin))
    await copy(command(entry))
    const { stdout } = await run(
      windows ? 'cmd.exe' : '/bin/sh',
      windows ? ['/d', '/s', '/c', `"${copied}"`] : ['-c', copied],
      { windowsVerbatimArguments: windows, windowsHide: true, timeout: 5000 }
    )
    assert.equal(stdout.trim(), `${version} --stdio`)
  }
}

async function checkPathRefresh() {
  const previous = global.Server
  const tools = join(base, 'added tools')
  const deno = join(tools, windows ? 'deno.exe' : 'deno')
  await mkdir(tools)
  await writeFile(deno, 'fixture', { mode: 0o755 })
  let path = ''
  let reads = 0
  const provider = new EnvSyncCoordinator(async () => {
    reads++
    return { env: { PATH: path } }
  })
  global.Server = { BaseDir: base } as typeof global.Server
  EnvSync.setProvider(provider)
  try {
    // Connect the renderer to the fork through the real shared environment cache.
    const controller = new LspController({
      send(method, argument) {
        const result = lsp.exec(method, ...(argument ? [argument] : []))
        return {
          key: method,
          then: (reply) => {
            result.then(
              (data) => reply(method, { code: 0, data }),
              (error) => reply(method, { code: 1, msg: error.message })
            )
          }
        }
      },
      off() {},
      notice: assert.fail
    })
    const item = () => controller.items.find((row) => row.id === 'deno-lsp')!
    await controller.refresh()
    assert.equal(item().status, 'missing')
    path = tools
    await controller.refresh()
    assert.equal(reads, 1, 'Automatic scans should reuse the cached environment')
    const manual = () => controller.refresh({ reloadPath: true })
    await Promise.all([manual(), manual()])
    assert.equal(controller.error, '')
    assert.equal(item().status, 'detected', 'Manual refresh must discover a new PATH directory')
    assert.equal(item().commands[0].path, deno)
    assert.equal(reads, 2)
    path = ''
    await controller.refresh()
    assert.equal(item().status, 'detected')
    await manual()
    assert.equal(item().status, 'missing')
    assert.deepEqual(item().commands, [])
    assert.equal(reads, 3)
    await assert.rejects(async () => lsp.exec('list', tools), /Invalid LSP request/)
    await assert.rejects(async () => lsp.exec('list', 'reloadPath', tools), /Invalid LSP request/)
    await controller.refresh()
    assert.equal(reads, 3, 'Invalid requests must not clear the environment cache')
  } finally {
    EnvSync.setProvider(undefined)
    global.Server = previous
  }
}

async function checkWindowsPath() {
  const dart = String.raw`C:\Program Files\Flutter\bin\dart.bat`
  const deno = String.raw`D:\SDK\deno.exe`
  const node = 'D:\\SDK\\node.exe'
  const npm = 'D:\\SDK\\npm.exe'
  const cli = 'D:\\SDK\\node_modules\\npm\\bin\\npm-cli.js'
  const files = new Set([dart, deno, 'relative\\dart.exe', node, 'D:\\SDK\\npm.cmd'])
  const win = await loadIsolated(
    'src/fork/module/LSP/Installer.ts',
    {
      './Ruby': {},
      './Dotnet': {},
      './Releases': {},
      'node:path': win32,
      'node:fs': {
        constants,
        accessSync(path: string) {
          if (!files.has(path)) throw new Error('Missing test executable')
        },
        realpathSync: (path: string) => (path === node ? 'E:\\Node\\node.exe' : path),
        statSync: () => ({ isFile: () => true, size: 1 })
      }
    },
    { process: { platform: 'win32' } }
  )
  const { requirements } = win.createInstaller({
    Path: String.raw`"relative"; "C:\Program Files\Flutter\bin" ;D:\SDK`
  })
  assert.equal(requirements({ source: 'sdk', entries: ['dart'] }).sdkPath, dart)
  assert.equal(requirements({ source: 'sdk', entries: ['deno'] }).sdkPath, deno)
  const missing = () =>
    Array.from(win.createInstaller({ PATH: 'D:\\SDK' }).requirements({ source: 'npm' }).missing)
  assert.deepEqual(missing(), ['npm'], 'Do not launch a batch file through execFile')
  files.add(npm)
  assert.deepEqual(missing(), [], 'A native npm.exe shim is usable without a bundled CLI')
  files.delete(npm)
  files.add(cli)
  assert.deepEqual(missing(), [], 'A Node link may have a CLI next to the link')
  const swift = 'D:\\Dev;Tools\\sourcekit-lsp.exe'
  files.add(swift)
  const quoted = win.createInstaller({ Path: ' "D:\\Dev;Tools" ;D:\\SDK' })
  assert.equal(quoted.requirements({ source: 'sdk', entries: ['sourcekit-lsp'] }).sdkPath, swift)
  assert.equal(quoted.requirements({ source: 'sdk', entries: ['deno'] }).sdkPath, deno)
  const malformed = win.createInstaller({ PATH: ';;"E:\\Unclosed;D:\\SDK' })
  assert.equal(malformed.requirements({ source: 'npm' }).missing.length, 0)
  const leading = win.createInstaller({ PATH: ';D:\\SDK' })
  assert.equal(leading.requirements({ source: 'sdk', entries: ['deno'] }).sdkPath, deno)
}

async function checkToolchains() {
  await checkWindowsPath()
  const tools = join(base, 'tools')
  const invalid = join(base, 'invalid')
  const dart = windows ? 'dart.bat' : 'dart'
  await mkdir(join(invalid, dart), { recursive: true })
  await mkdir(tools)
  const marker = join(base, 'unexpected-launch')
  const probe = windows ? `@echo ran > "${marker}"\r\n` : `#!/bin/sh\ntouch "${marker}"\n`
  const swift = windows ? 'sourcekit-lsp.exe' : 'sourcekit-lsp'
  // An empty file with execute permission must not mask a later valid PATH entry.
  await writeFile(join(invalid, swift), '', { mode: 0o755 })
  await writeFile(join(invalid, windows ? 'deno.exe' : 'deno'), '', { mode: 0o755 })
  for (const name of [dart, swift]) {
    await writeFile(join(tools, name), probe, { mode: 0o755 })
  }
  const installer = createInstaller({ PATH: [invalid, tools].join(delimiter) })
  const manager = new LspManager(base, installer.install, installer.requirements)
  const initial = await readdir(base)
  const items = await manager.list()
  const external = items.filter((row) => row.source === 'sdk')
  assert.equal(external.length, 3)
  for (const item of external) {
    assert.equal(item.directory, '')
    assert.equal(item.version, undefined)
    for (const action of ['install', 'update', 'uninstall'] as const) {
      await assert.rejects(manager.change(action, item.id), /Unknown LSP operation/)
    }
  }
  const byId = (id: string) => external.find((row) => row.id === id)!
  assert.equal(byId('dart-language-server').status, 'detected')
  assert.deepEqual(byId('dart-language-server').commands, [
    { path: join(tools, dart), args: ['language-server', '--protocol=lsp'] }
  ])
  assert.deepEqual(byId('sourcekit-lsp').commands, [{ path: join(tools, swift), args: [] }])
  assert.equal(byId('deno-lsp').status, 'missing')
  assert.deepEqual(byId('deno-lsp').missing, ['deno'])
  assert.deepEqual(byId('deno-lsp').commands, [])
  const deno = join(tools, windows ? 'deno.exe' : 'deno')
  await writeFile(deno, probe, { mode: 0o755 })
  const detected = (await manager.list()).filter((row) => row.source === 'sdk')
  assert.equal(detected.length, 3)
  assert.ok(detected.every((row) => row.status === 'detected'))
  const found = detected.find((row) => row.id === 'deno-lsp')!
  assert.deepEqual(found.commands, [{ path: deno, args: ['lsp'] }])
  if (!windows) {
    // A toolchain shim may dispatch by its invocation name. Keep the PATH alias in the command.
    await rm(deno)
    await symlink('sourcekit-lsp', deno)
    const linked = (await manager.list()).find((row) => row.id === 'deno-lsp')!
    assert.equal(linked.commands[0].path, deno)
    await rm(deno)
    const removed = (await manager.list()).find((row) => row.id === 'deno-lsp')!
    assert.equal(removed.status, 'missing')
    assert.deepEqual(removed.commands, [])
  }
  assert.deepEqual(
    await readdir(base),
    initial,
    'Scanning and rejected actions must not write files'
  )
  return { items, detected }
}

async function whileOpen(row: LspItem, check: () => Promise<void>) {
  const file = row.commands[0].path
  if (!windows) {
    const handle = await open(file, 'r')
    try {
      await check()
      assert.equal(await handle.readFile('utf8'), script(row.version!))
    } finally {
      await handle.close()
    }
    return
  }
  // Node opens files with delete sharing on Windows. Hold a real non-delete-sharing
  // handle until stdin closes; never interpolate the path into PowerShell source.
  const holder = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    $file = [IO.File]::Open($env:FLYENV_TEST_ENTRY, 'Open', 'Read', 'Read')
    try { [Console]::WriteLine('ready'); [Console]::ReadLine() | Out-Null }
    finally { $file.Dispose() }
  `
    ],
    { env: { ...process.env, FLYENV_TEST_ENTRY: file }, windowsHide: true, timeout: 30000 }
  )
  const lines = createInterface({ input: holder.stdout })
  const closed = once(holder, 'close')
  try {
    const [ready] = await Promise.race([once(lines, 'line'), closed])
    assert.equal(ready, 'ready', 'Could not hold the Windows entry open')
    await check()
    assert.equal(holder.exitCode, null)
  } finally {
    lines.close()
    holder.stdin.end()
    const [code] = await closed
    assert.equal(code, 0)
  }
}

try {
  await checkPathRefresh()
  const launch = await loadLauncher(await checkToolchains())
  const manager = new LspManager(base, fixture('2.0.0'))
  const scan = async () => (await manager.list()).find((row) => row.id === id)!
  const external = new LspManager(join(base, 'external'), fixture('3.0.0'))
  const outside = (await external.change('install', id)).item
  const first = (await new LspManager(base, fixture('1.0.0')).change('install', id)).item
  const marker = join(first.directory, '.flyenv-lsp.json')
  for (const action of ['update', 'uninstall'] as const) {
    const before = await scan()
    await launch(before, action === 'update' ? '1.0.0' : '2.0.0')
    const receipt = await readFile(marker, 'utf8')
    let blocked = false
    await whileOpen(before, async () => {
      let stage = ''
      try {
        const result = await manager.change(action, id, (value) => (stage = value))
        console.log(`LSP open file: ${action} allowed, ${result.warnings.length} cleanup warnings`)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (!windows || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(code ?? '')) throw error
        assert.equal(stage, action === 'update' ? 'publish' : 'remove')
        assert.equal(await readFile(marker, 'utf8'), receipt)
        await launch(await scan(), before.version!)
        blocked = true
        console.log(`LSP open file: ${action} blocked (${code}), receipt and old command intact`)
      }
    })
    if (blocked) {
      await manager.change(action, id)
      console.log(`LSP released file: ${action} retry succeeded`)
    }
    if (action === 'update') await launch(await scan(), '2.0.0')
    else assert.equal((await scan()).status, 'missing')
  }
  // Even a valid receipt at the other end cannot make a junction a managed directory.
  await symlink(outside.directory, first.directory, 'junction')
  assert.equal((await scan()).status, 'unknown')
  for (const action of ['install', 'update', 'uninstall'] as const) {
    await assert.rejects(manager.change(action, id))
  }
  await launch(
    (await external.list()).find((row) => row.id === id)!,
    '3.0.0'
  )
  console.log(
    `LSP platform: ${windows ? '.cmd and junction' : 'POSIX command and symlink'}, external installation intact`
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
