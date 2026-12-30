import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { createRequire } from 'node:module'
import { posix, win32 } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { ElectronKill } from './electron-process-kill'

// Exercise the real entry point and its process helper. Never start Vite, touch
// the project output, or allow a subprocess to escape the test.
const { outputFiles } = await build({
  entryPoints: ['scripts/dev-runner.ts'],
  write: false,
  platform: 'node',
  bundle: true,
  packages: 'external',
  external: ['../configs/*', '../src/shared/utils', './fix', './build-language-assets'],
  format: 'cjs',
  supported: { 'dynamic-import': false },
  define: { 'import.meta.url': JSON.stringify(import.meta.url) }
})

class Child extends EventEmitter {
  pid = 12345
  stderr = new EventEmitter()
  stdout = new EventEmitter()
  exitCode: number | null = null
  signalCode: string | null = null
  killed = false
  canStop = true
  signals: string[] = []
  kill(signal: string) {
    this.signals.push(signal)
    this.killed = this.canStop
    return this.canStop
  }
  close() {
    this.exitCode = 0
    this.emit('exit', 0)
    this.emit('close', 0)
  }
}

async function runner(windows = true, smoke = false, listen = async () => {}) {
  const path = windows ? win32 : posix
  const root = windows ? `C:\\FlyEnv LSP's test & tools` : `/tmp/FlyEnv LSP's test & tools`
  const electron = path.join(
    root,
    'node_modules',
    'electron',
    'dist',
    windows ? 'electron.exe' : 'electron'
  )
  const commands: string[] = []
  const children: Child[] = []
  const errors: unknown[] = []
  const launches: { file: string; args: string[]; shell: boolean }[] = []
  const watchers: Record<string, (event: string, file: string) => void> = {}
  let revision = 0
  const builds: string[] = []
  const compiler = {
    build: async (target: string) => {
      builds.push(target)
    }
  }
  const processes = {
    exec(command: string, _opts: unknown, done: (error: null, stdout: string) => void) {
      commands.push(command)
      done(null, '[]')
    },
    spawn(file: string, args: string[], options: { shell?: boolean }) {
      launches.push({ file, args: [...args], shell: options.shell ?? false })
      const child = new Child()
      children.push(child)
      return child
    }
  }
  const hostRequire = createRequire(import.meta.url)
  function requireMock(name: string): unknown {
    switch (name) {
      case 'node:module':
        return { createRequire: () => requireMock }
      case 'child_process':
      case 'node:child_process':
        return processes
      case 'node:path':
      case 'path':
        return path
      case 'node:url':
      case 'node:util':
      case 'node:events':
      case 'md5':
        return hostRequire(name)
      case 'electron':
        return electron
      case 'vite':
        return { createServer: () => ({ listen }) }
      case 'esbuild':
        return compiler
      case '../configs/vite.config':
        return {}
      case '../configs/esbuild.config.win':
      case '../configs/esbuild.config':
        return { dev: 'main', devFork: 'fork' }
      case '../src/shared/utils':
        return { isWindows: () => windows, isLinux: () => !windows, isMacOS: () => false }
      case './fix':
        return { DoFix() {} }
      case './build-language-assets':
        return { buildLanguageAssets() {} }
      case 'fs-extra':
        return {
          watch(dir: string, _opts: unknown, listener: (typeof watchers)[string]) {
            watchers[path.basename(dir)] = listener
          },
          statSync: () => ({ isFile: () => true }),
          readFileSync: () => String(++revision)
        }
      default:
        throw new Error(`Unexpected dev runner dependency: ${name}`)
    }
  }
  const exits: number[] = []
  const host = Object.assign(new EventEmitter(), {
    env: { FLYENV_DATA_ROOT: root, FLYENV_PLUGIN_SMOKE: smoke ? '1' : '' },
    kill: () => commands.push('raw PID signal'),
    exit: (code: number) => exits.push(code)
  })
  runInNewContext(outputFiles[0].text, {
    require: requireMock,
    global: {},
    process: host,
    console: { log() {}, error: (error: unknown) => errors.push(error) },
    setTimeout: (callback: () => void) => callback()
  })
  await tick()
  return {
    host,
    exits,
    children,
    launches,
    commands,
    errors,
    builds,
    compiler,
    electron,
    profile: `--user-data-dir=${path.join(root, 'electron-user-data')}`,
    async edit() {
      watchers.main('change', 'index.ts')
      await tick()
    }
  }
}

test('Windows startup leaves unrelated Electron processes alone', async () => {
  const app = await runner()
  assert.deepEqual(app.commands, [])
  assert.deepEqual(app.builds, ['main', 'fork'])
  assert.equal(app.children.length, 1)
})

test('runner forwards termination to its own child and waits before exiting', async () => {
  const app = await runner()
  app.host.emit('SIGTERM')
  assert.deepEqual(app.children[0].signals, ['SIGTERM'])
  assert.deepEqual(app.exits, [])
  app.children[0].close()
  await tick()
  assert.deepEqual(app.exits, [143])
  assert.deepEqual(app.commands, [])
})

test('interrupt during replacement cancels the restart without a second signal', async () => {
  const app = await runner()
  await app.edit()
  app.host.emit('SIGINT')
  assert.deepEqual(app.children[0].signals, ['SIGINT'])
  app.children[0].close()
  await tick()
  assert.equal(app.children.length, 1)
  assert.deepEqual(app.exits, [130])
})

test('a failed Vite startup must not leave builds writing to dist on every edit', async () => {
  const app = await runner(true, false, async () => {
    throw new Error('listen failed')
  })
  await app.edit()
  assert.ok(app.errors.length > 0)
  assert.deepEqual(app.builds, [])
  assert.deepEqual(app.launches, [])
})

test('direct executable receives a single literal profile argument, including in plugin smoke mode', async () => {
  for (const windows of [true, false]) {
    for (const smoke of [true, false]) {
      const app = await runner(windows, smoke)
      assert.deepEqual(app.launches, [
        {
          file: app.electron,
          shell: false,
          args: [...(smoke ? [] : ['--inspect=5858']), app.profile, 'dist/electron/main.mjs']
        }
      ])
    }
  }
})

test('rebuild waits for successful compilation and the owned child’s exit; duplicate edits do not double-stop', async () => {
  const app = await runner()
  const [old] = app.children
  const pending = Promise.withResolvers<void>()
  app.compiler.build = async () => pending.promise
  await app.edit()
  await app.edit()
  assert.deepEqual(old.signals, [])
  pending.resolve()
  await tick()
  assert.equal(old.signals.length, 1)
  assert.equal(app.children.length, 1)
  old.close()
  await tick()
  assert.equal(app.children.length, 2)
  assert.deepEqual(app.commands, [])
  app.children[1].close()
  await tick()
  assert.equal(app.children.length, 2)
  await app.edit()
  assert.equal(app.children.length, 3)
  assert.deepEqual(app.children[1].signals, [])
})

test('build and stop failures prevent replacement; later edits can recover', async () => {
  const app = await runner()
  const [old] = app.children
  app.compiler.build = async () => {
    throw new Error('build failed')
  }
  await app.edit()
  assert.deepEqual(old.signals, [])
  assert.ok(app.errors.length > 0)
  app.errors.length = 0
  app.compiler.build = async () => {}
  old.canStop = false
  await app.edit()
  assert.equal(app.children.length, 1)
  assert.ok(app.errors.length > 0)
  old.canStop = true
  await app.edit()
  old.close()
  await tick()
  assert.equal(app.children.length, 2)
  assert.deepEqual(app.commands, [])
})

test('spawn error and stale close do not replace or forget a newer child', async () => {
  const app = await runner()
  const [failed] = app.children
  failed.emit('error', new Error('spawn failed'))
  failed.emit('close', -1)
  await tick()
  assert.equal(app.errors.length, 1)
  assert.equal(app.children.length, 1)
  await app.edit()
  const second = app.children[1]
  await app.edit()
  second.emit('exit', 0)
  await tick()
  second.emit('close', 0)
  await app.edit()
  assert.equal(app.children.length, 3)
  assert.equal(app.children[2].signals.length, 1)
  app.children[2].close()
  await tick()
  assert.equal(app.children.length, 4)
})

test(
  'stopping a real child leaves a separate process with the same executable running',
  { timeout: 10000 },
  async (t) => {
    const start = () =>
      spawn(process.execPath, ['-e', `console.log('ready'); setTimeout(() => {}, 8000)`])
    const owned = start()
    const other = start()
    const children = [owned, other]
    const closed = Promise.all(children.map((child) => once(child, 'close')))
    t.after(async () => {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      }
      await closed
    })
    await Promise.all(children.map((child) => once(child.stdout, 'data')))
    await ElectronKill(owned)
    assert.ok(owned.exitCode !== null || owned.signalCode !== null)
    await ElectronKill(owned)
    assert.equal(other.exitCode, null)
    assert.equal(other.signalCode, null)
    assert.equal(other.killed, false)
  }
)
