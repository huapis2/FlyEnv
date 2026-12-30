import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { Progress, ServerSpec } from './Catalog'
import { installRelease } from './Releases'

const exec = promisify(execFile)
const windows = process.platform === 'win32'
function executable(file: string) {
  try {
    accessSync(file, constants.X_OK)
    if (statSync(file).isFile()) return realpathSync(file)
  } catch {
    /* An inaccessible PATH candidate is not a runtime. */
  }
  return undefined
}

export function createInstaller(env: NodeJS.ProcessEnv) {
  const paths = (env.PATH ?? env.Path ?? '').split(delimiter).filter(isAbsolute)
  const find = (name: string) => {
    for (const dir of paths) {
      const file = executable(join(dir, windows ? `${name}.exe` : name))
      if (file) return file
    }
    return undefined
  }
  const node = find('node')
  const npm =
    node &&
    (executable(join(dirname(node), 'node_modules/npm/bin/npm-cli.js')) ??
      executable(join(dirname(node), '../lib/node_modules/npm/bin/npm-cli.js')) ??
      (!windows ? find('npm') : undefined))
  const python = windows ? 'python' : 'python3'
  const tools: Record<string, string | undefined> = {
    node,
    npm,
    go: find('go'),
    java: find('java'),
    [python]: find(python)
  }
  const requirements = (server: ServerSpec) => {
    const requires =
      server.source === 'npm'
        ? ['node', 'npm']
        : server.source === 'go'
          ? ['go']
          : server.source === 'eclipse'
            ? ['java', python]
            : []
    return { requires, missing: requires.filter((name) => !tools[name]) }
  }
  async function install(server: ServerSpec, dir: string, progress: Progress) {
    if (server.source === 'github' || server.source === 'eclipse')
      return installRelease(server, dir, progress)
    const run = async (bin: string, args: string[], extra: NodeJS.ProcessEnv = {}) => {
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
    await run(node!, [
      npm!,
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
