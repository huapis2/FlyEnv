import { createServer } from 'vite'
import { spawn, type ChildProcess } from 'node:child_process'
import { build } from 'esbuild'
import _fs from 'fs-extra'
import _path from 'path'
import _md5 from 'md5'

import viteConfig from '../configs/vite.config'
import { DoFix } from './fix'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
import { ElectronKill } from './electron-process-kill'
import { isLinux, isMacOS, isWindows } from '../src/shared/utils'
import { buildLanguageAssets } from './build-language-assets'

const require = createRequire(import.meta.url)

global.require = require

const __dirname = dirname(fileURLToPath(import.meta.url))

const { copySync } = _fs

let electronProcess: ChildProcess | null = null

async function launchViteDevServer(openInBrowser = false) {
  const config = openInBrowser ? viteConfig.serveConfig : viteConfig.serverConfig
  const server = await createServer({
    ...config,
    configFile: false
  })
  await server.listen()
}

async function buildMainProcess() {
  await DoFix()
  await buildLanguageAssets({
    sourceRoot: _path.resolve(__dirname, '../src/lang'),
    outputRoot: _path.resolve(__dirname, '../dist/electron/static/lang')
  })
  if (!isWindows() && !isMacOS() && !isLinux()) throw new Error('Unsupported platform')
  const { default: config } = isWindows()
    ? await import('../configs/esbuild.config.win')
    : await import('../configs/esbuild.config')
  // Both builds write to dist. Don't allow a later rebuild to race a pending writer.
  const results = await Promise.allSettled([build(config.dev), build(config.devFork)])
  const failures = results.filter((result) => result.status === 'rejected')
  if (failures.length) {
    throw new AggregateError(
      failures.map((result) => result.reason),
      'FlyEnv build failed'
    )
  }
}

function logPrinter(data: Buffer) {
  const log = `\n  ${data.toString().split(/\r?\n/).join('\n  ')}\n`

  if (log.includes('EGL Driver message (Error) eglQueryDeviceAttribEXT: Bad attribute.')) {
    return
  }

  if (/[0-9A-z]+/.test(log)) {
    console.log(log)
  }
}

function runElectronApp() {
  const args = [
    ...(process.env.FLYENV_PLUGIN_SMOKE ? [] : ['--inspect=5858']),
    ...(process.env.FLYENV_DATA_ROOT
      ? [`--user-data-dir=${_path.resolve(process.env.FLYENV_DATA_ROOT, 'electron-user-data')}`]
      : []),
    'dist/electron/main.mjs'
  ]
  // Use the package's native executable, not the Windows .cmd shim or a shell.
  const child = spawn(require('electron') as string, args, { stdio: 'pipe', shell: false })
  electronProcess = child
  child.stderr.on('data', logPrinter)
  child.stdout.on('data', logPrinter)
  child.on('error', (error) => console.error('Electron process error:', error))
  child.once('close', () => {
    if (electronProcess === child) electronProcess = null
  })
}

const viteReady = launchViteDevServer()
let building = false
let pending = false
let shuttingDown = false

// Direct launch bypasses electron/cli.js, including its signal forwarding.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    if (shuttingDown) return
    shuttingDown = true
    try {
      await ElectronKill(electronProcess, signal)
    } catch (error) {
      console.error('FlyEnv development shutdown failed:', error)
      process.exit(1)
    }
    process.exit(signal === 'SIGINT' ? 130 : 143)
  })
}

async function rebuild() {
  if (shuttingDown) return
  if (building) {
    pending = true
    return
  }
  building = true
  do {
    pending = false
    try {
      await viteReady
      await buildMainProcess()
      if (pending || shuttingDown) continue
      await ElectronKill(electronProcess)
      if (!pending && !shuttingDown) runElectronApp()
    } catch (error) {
      console.error('FlyEnv development startup failed:', error)
    }
  } while (pending && !shuttingDown)
  building = false
}

void rebuild()

// Watch for changes in main files
let preveMd5 = ''
let fsWait = false
const next = (base: string, file?: string | null) => {
  if (file) {
    if (fsWait) return
    const fullPath = _path.join(base, file)
    try {
      if (!_fs.statSync(fullPath).isFile()) return
    } catch {
      return
    }
    const currentMd5 = _md5(_fs.readFileSync(fullPath)) as string
    if (currentMd5 == preveMd5) {
      return
    }
    fsWait = true
    preveMd5 = currentMd5
    console.log(`${file} file has been updated`)
    void rebuild()
    setTimeout(() => {
      fsWait = false
    }, 500)
  }
}
const mainPath = _path.resolve(__dirname, '../src/main/')
_fs.watch(
  mainPath,
  {
    recursive: true
  },
  (event, filename) => {
    next(mainPath, filename)
  }
)

const forkPath = _path.resolve(__dirname, '../src/fork/')
_fs.watch(
  forkPath,
  {
    recursive: true
  },
  (event, filename) => {
    next(forkPath, filename)
  }
)

const langPath = _path.resolve(__dirname, '../src/lang/')
_fs.watch(langPath, { recursive: true }, (event, filename) => {
  next(langPath, filename)
})

const staticPath = _path.resolve(__dirname, '../static/')
_fs.watch(
  staticPath,
  {
    recursive: true
  },
  (event, filename) => {
    if (filename) {
      if (fsWait) return
      const from = _path.join(staticPath, filename)
      try {
        if (!_fs.statSync(from).isFile()) return
      } catch {
        return
      }
      const currentMd5 = _md5(_fs.readFileSync(from)) as string
      if (currentMd5 == preveMd5) {
        return
      }
      fsWait = true
      preveMd5 = currentMd5
      const to = _path.resolve(__dirname, '../dist/electron/static/', filename)
      console.log(`${filename} file has been updated`)
      console.log('Copying file: ', from, to)
      copySync(from, to)
      setTimeout(() => {
        fsWait = false
      }, 500)
    }
  }
)
