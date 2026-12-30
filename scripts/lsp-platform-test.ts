import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { release, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { compileScript, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import type { LspItem, ServerSpec } from '../src/fork/module/LSP/Catalog'
import { LspManager } from '../src/fork/module/LSP/Manager'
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

// Exercise the actual SFC's copy handlers without changing the system clipboard.
async function loadLauncher() {
  const { descriptor } = parse(await readFile('src/render/components/LSP/Index.vue', 'utf8'))
  const source = join(base, 'page.ts')
  await writeFile(source, compileScript(descriptor, { id: 'lsp-platform' }).content)
  let copied = ''
  const { default: page } = await loadIsolated(source, {
    vue: { ...vue, onMounted() {} },
    '@element-plus/icons-vue': {},
    'element-plus': { ElMessage: { success() {}, error: assert.fail } },
    '@/util/NodeFn': { clipboard: { writeText: (text: string) => (copied = text) } },
    '@lang/index': { I18nT: (key: string) => key },
    './Controller': {}
  })
  const { command, copy } = page.setup({}, { expose() {} })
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
  const launch = await loadLauncher()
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
