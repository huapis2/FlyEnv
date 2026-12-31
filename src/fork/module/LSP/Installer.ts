import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { Progress, ServerSpec } from './Catalog'
import { installDotnet } from './Dotnet'
import { installRelease } from './Releases'
import { installRuby } from './Ruby'

export type Run = (bin: string, args: string[], extra?: NodeJS.ProcessEnv) => Promise<string>
const exec = promisify(execFile)
const windows = process.platform === 'win32'
function usableFile(file: string, mode: number) {
  try {
    accessSync(file, mode)
    const info = statSync(file)
    // Shims and multi-call binaries dispatch by the name used to invoke them.
    if (info.isFile() && info.size > 0) return file
  } catch {
    /* An inaccessible PATH candidate is not a runtime. */
  }
  return undefined
}

function bundledNpm(node: string) {
  const bins = new Set<string>()
  try {
    bins.add(dirname(realpathSync(node)))
  } catch {
    // The PATH entry can still have a readable CLI alongside it.
  }
  bins.add(dirname(node))
  for (const bin of bins) {
    const cli =
      usableFile(join(bin, 'node_modules/npm/bin/npm-cli.js'), constants.R_OK) ??
      usableFile(join(bin, '../lib/node_modules/npm/bin/npm-cli.js'), constants.R_OK)
    if (cli) return cli
  }
  return undefined
}

function searchPaths(path: string) {
  if (!windows) return path.split(delimiter).filter(isAbsolute)
  // Only a fully quoted Windows PATH entry may contain a literal semicolon.
  const entries = path.matchAll(/(?:^|;)\s*(?:"([^"]*)"\s*(?=;|$)|([^;]+))/g)
  return Array.from(entries, ([, quoted, plain]) => quoted ?? plain.trim()).filter(isAbsolute)
}

export function createInstaller(env: NodeJS.ProcessEnv) {
  const path = env.PATH ?? env.Path ?? ''
  const paths = searchPaths(path)
  const find = (name: string) => {
    for (const dir of paths) {
      const file = usableFile(join(dir, windows ? `${name}.exe` : name), constants.X_OK)
      if (file) return file
      if (windows && name === 'dart') {
        // Flutter adds its bin directory (with dart.bat) to PATH.
        const dart = usableFile(join(dir, 'dart.bat'), constants.X_OK)
        if (dart) return dart
      }
    }
    return undefined
  }
  const node = find('node')
  const npmCli = node && bundledNpm(node)
  const npm = npmCli ?? (node && find('npm'))
  const python = windows ? 'python' : 'python3'
  const tools: Record<string, string | undefined> = {
    node,
    npm,
    ruby: find('ruby'),
    dotnet: find('dotnet'),
    tar: windows ? undefined : find('tar'),
    go: find('go'),
    java: find('java'),
    [python]: find(python)
  }
  const requiredTools: Record<Exclude<ServerSpec['source'], 'sdk'>, string[]> = {
    npm: ['node', 'npm'],
    go: ['go'],
    eclipse: ['java', python],
    github: [],
    gem: ['ruby'],
    dotnet: ['dotnet']
  }
  const requirements = (server: ServerSpec) => {
    if (server.source === 'sdk') {
      const tool = server.entries[0]
      const sdkPath = find(tool)
      return { requires: [tool], missing: sdkPath ? [] : [tool], sdkPath }
    }
    const requires = server.id === 'zls' && !windows ? ['tar'] : requiredTools[server.source]
    return { requires, missing: requires.filter((name) => !tools[name]) }
  }
  async function install(server: ServerSpec, dir: string, progress: Progress) {
    if (server.source === 'github' || server.source === 'eclipse')
      return installRelease(server, dir, progress, tools.tar, path)
    if (server.source === 'sdk') throw new Error('Managed by the SDK')
    const run: Run = async (bin, args, extra = {}) => {
      try {
        const { stdout } = await exec(bin, args, {
          cwd: dir,
          env: { ...env, ...extra },
          timeout: 15 * 60 * 1000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024
        })
        return stdout
      } catch (error) {
        // Do not relay command lines, registry credentials or full build output over IPC.
        const reason = error as { code?: string | number; stderr?: string; killed?: boolean }
        const code =
          reason.stderr?.match(/(?:npm (?:error|ERR!) code )([A-Z0-9_]+)/)?.[1] ?? reason.code
        throw new Error(
          `${server.name}: ${reason.killed ? 'timeout' : `installation failed (${code ?? 'unknown'})`}`
        )
      }
    }
    if (server.source === 'dotnet') {
      progress('dotnet')
      return installDotnet(server, dir, tools.dotnet!, run)
    }
    if (server.source === 'gem') {
      progress('gem')
      return installRuby(server, dir, tools.ruby!, run)
    }
    if (server.source === 'go') {
      progress('go')
      await run(tools.go!, ['install', 'golang.org/x/tools/gopls@latest'], {
        GOBIN: dir,
        GOWORK: 'off'
      })
      const data = await run(tools.go!, ['version', '-m', join(dir, server.entries[0])])
      const version = data.match(/\bmod\s+golang\.org\/x\/tools\/gopls\s+(v[^\s]+)/)?.[1]
      if (!version) throw new Error('Cannot identify gopls build')
      return version
    }
    progress('npm')
    const packages = server.packages!
    await writeFile(join(dir, 'package.json'), JSON.stringify({ private: true }), { flag: 'wx' })
    // A standalone PATH npm may be a shell script or native shim, not a JS file.
    await run(npmCli ? node! : npm!, [
      ...(npmCli ? [npmCli] : []),
      'install',
      '--prefix',
      dir,
      // The manager removes the whole stage, but publishes only its new/ child.
      '--cache',
      join(dirname(dir), 'npm-cache'),
      '--global=false',
      '--ignore-scripts',
      '--bin-links',
      '--engine-strict',
      '--no-audit',
      '--no-fund',
      '--no-save',
      '--no-package-lock',
      ...packages
    ])
    const data = JSON.parse(
      await readFile(join(dir, 'node_modules', packages[0], 'package.json'), 'utf8')
    )
    if (data.name !== packages[0] || typeof data.version !== 'string')
      throw new Error('Invalid npm package')
    return data.version as string
  }
  return { install, requirements }
}
