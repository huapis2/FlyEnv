import { constants } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { DataRootLease } from '../../runtime/DataRootLease'
import { catalog, assetName } from './Catalog'
import type { Action, ChangeResult, LspItem, Progress, ServerSpec } from './Catalog'

const marker = '.flyenv-lsp.json'
const owner = 'FlyEnv/LSP/1'
const info = (path: string) =>
  lstat(path).catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
const text = (error: unknown) => (error instanceof Error ? error.message : String(error))

type Installer = (server: ServerSpec, directory: string, progress: Progress) => Promise<string>
type Requirements = Pick<LspItem, 'requires' | 'missing'> & { sdkPath?: string }

// Never use the renderer or the receipt as a source of executable/deletion paths.
async function verifyEntries(server: ServerSpec, directory: string, version: string) {
  const root = await realpath(directory)
  const {
    entries,
    readable = [],
    executable = []
  } = (await server.resolveFiles?.(version, directory)) ?? {
    entries: server.entries
  }
  const check = async (entry: string, mode: number) => {
    const file = join(directory, entry)
    const rel = relative(root, await realpath(file))
    if (isAbsolute(rel) || rel.split(sep)[0] === '..') {
      throw new Error(`Invalid LSP entry: ${entry}`)
    }
    const info = await stat(file)
    if (!info.isFile() || !info.size) throw new Error(`Invalid LSP entry: ${entry}`)
    await access(file, mode)
  }
  for (const entry of [...entries, ...executable]) await check(entry, constants.X_OK)
  for (const file of readable) await check(file, constants.R_OK)
  return entries
}

export class LspManager {
  private readonly root: string
  constructor(
    base: string,
    private readonly install: Installer,
    private readonly requirements: (server: ServerSpec) => Requirements = () => ({
      requires: [],
      missing: []
    })
  ) {
    if (!base || !isAbsolute(base)) throw new Error('Invalid FlyEnv data directory')
    this.root = join(base, 'lsp')
  }

  private async checkRoot() {
    const root = await info(this.root)
    if (root && !root.isDirectory()) throw new Error('Unsafe LSP root')
    if (root) await access(this.root, constants.R_OK | constants.X_OK)
  }

  private row(server: ServerSpec): LspItem {
    const { id, name, language, source } = server
    const { requires, missing, sdkPath } = this.requirements(server)
    const detected = source === 'sdk' && sdkPath
    return {
      id,
      name,
      language,
      source,
      directory: source === 'sdk' ? '' : join(this.root, id),
      commands: detected ? [{ path: sdkPath, args: server.args ?? [] }] : [],
      status: detected ? 'detected' : 'missing',
      unsupported: source === 'github' && !assetName(id, '0', process.platform, process.arch),
      requires,
      missing
    }
  }

  private installed(server: ServerSpec, version: string, entries: string[]): LspItem {
    const row = this.row(server)
    return {
      ...row,
      status: 'installed',
      version,
      commands: entries.map((entry) => ({
        path: join(row.directory, entry),
        args: server.args ?? (server.source === 'npm' ? ['--stdio'] : [])
      }))
    }
  }

  private async inspect(server: ServerSpec, directory?: string): Promise<LspItem> {
    const row = this.row(server)
    const dir = directory ?? row.directory
    try {
      const folder = await info(dir)
      if (!folder) return row
      const receipt = join(dir, marker)
      if (!folder.isDirectory() || !(await info(receipt))?.isFile())
        throw new Error('Not a FlyEnv installation')
      const data = JSON.parse(await readFile(receipt, 'utf8'))
      if (
        data?.owner !== owner ||
        data.id !== server.id ||
        typeof data.version !== 'string' ||
        !data.version
      ) {
        throw new Error('Invalid FlyEnv installation record')
      }
      row.version = data.version
      const entries = await verifyEntries(server, dir, data.version)
      return this.installed(server, data.version, entries)
    } catch (error) {
      return { ...row, status: row.version ? 'broken' : 'unknown', problem: text(error) }
    }
  }

  private async lockDirectory(id: string) {
    const lock = join(this.root, `.${id}.lock`)
    const existing = await info(lock)
    if (existing && !existing.isDirectory()) throw new Error('Unsafe LSP lock directory')
    return lock
  }

  // Called only under the same native lease as publication. A crash can leave
  // either the original or the replacement at the live path. Neither is overwritten.
  private async recover(server: ServerSpec, journal: string) {
    const record = await info(journal)
    if (!record) return
    if (!record.isFile()) throw new Error('Invalid LSP update journal')
    const data = JSON.parse(await readFile(journal, 'utf8'))
    const prefix = `.${server.id}-`
    if (
      data?.owner !== owner ||
      data.id !== server.id ||
      typeof data.stage !== 'string' ||
      !data.stage.startsWith(prefix) ||
      !/^[a-zA-Z0-9]{6}$/.test(data.stage.slice(prefix.length)) ||
      typeof data.previous !== 'string' ||
      !data.previous ||
      (data.previousStatus !== undefined &&
        data.previousStatus !== 'installed' &&
        data.previousStatus !== 'broken') ||
      typeof data.next !== 'string' ||
      !data.next
    )
      throw new Error('Invalid LSP update journal')

    const current = await this.inspect(server)
    if (current.status === 'missing') {
      const stage = join(this.root, data.stage)
      if (!(await info(stage))?.isDirectory()) throw new Error('Missing LSP recovery directory')
      const backup = join(stage, 'old')
      const old = await this.inspect(server, backup)
      // A repair can start from a broken installation. Older journals require a healthy backup.
      if (old.version !== data.previous || old.status !== (data.previousStatus ?? 'installed')) {
        throw new Error(`Cannot verify LSP backup: ${backup}`)
      }
      await rename(backup, current.directory)
    } else if (current.version !== data.previous && current.version !== data.next) {
      throw new Error('LSP installation changed during recovery')
    }
    // Recovery never recursively deletes a directory discovered on disk.
    // A stale journal blocks the next mutation, not a successful restoration.
    return rm(journal).catch(text)
  }

  private async scan(server: ServerSpec): Promise<LspItem> {
    if (server.source === 'sdk') return this.row(server)
    try {
      const lock = await this.lockDirectory(server.id)
      const journal = join(lock, 'update.json')
      const warnings: string[] = []
      if (await info(journal)) {
        const lease = await DataRootLease.acquire(lock)
        try {
          const warning = await this.recover(server, journal)
          if (warning) warnings.push(warning)
        } finally {
          await lease.release().catch((error) => warnings.push(text(error)))
        }
      }
      const item = await this.inspect(server)
      if (warnings.length) item.problem = [item.problem, ...warnings].filter(Boolean).join('; ')
      return item
    } catch (error) {
      return { ...this.row(server), status: 'unknown', problem: text(error) }
    }
  }

  async list() {
    await this.checkRoot()
    return Promise.all(catalog.map((server) => this.scan(server)))
  }

  async change(action: Action, id: string, progress: Progress = () => {}): Promise<ChangeResult> {
    const server = catalog.find((item) => item.id === id)
    if (!server || server.source === 'sdk' || !['install', 'update', 'uninstall'].includes(action))
      throw new Error('Unknown LSP operation')
    await mkdir(this.root, { recursive: true })
    await this.checkRoot()
    // A native lease spans workers and is released by the OS if the worker exits.
    const lock = await this.lockDirectory(id)
    const journal = join(lock, 'update.json')
    const lease = await DataRootLease.acquire(lock)
    let recorded = false
    const warnings: string[] = []
    let staging: string | undefined
    const warn = (error: unknown) => {
      warnings.push(text(error))
    }
    try {
      const recoveryError = await this.recover(server, journal)
      if (recoveryError) throw new Error(recoveryError)
      if (action === 'uninstall') {
        progress('remove')
        await this.checkRoot()
      }
      const before = await this.inspect(server)
      const dir = before.directory
      if (action === 'install' ? before.status !== 'missing' : !before.version) {
        throw new Error(before.problem ?? 'Installation changed. Refresh the list.')
      }
      if (action === 'uninstall') {
        // Keep the receipt until the payload is gone. A locked file must not
        // turn a partially removed installation into an unowned directory.
        staging = await mkdtemp(join(this.root, `.${id}-`))
        for (const entry of await readdir(dir)) {
          if (entry !== marker) await rm(join(dir, entry), { recursive: true })
        }
        // Retire the directory and receipt together. If the OS refuses the
        // rename, the original receipt is still in place for a manual retry.
        await rename(dir, join(staging, 'removed'))
        return { item: this.row(server), warnings }
      }
      if (before.unsupported || before.missing.length)
        throw new Error(`Requirements: ${before.missing.join(', ') || 'unsupported platform'}`)
      staging = await mkdtemp(join(this.root, `.${id}-`))
      const next = join(staging, 'new')
      await mkdir(next)
      const version = await this.install(server, next, progress)
      progress('verify')
      if (typeof version !== 'string' || !version || !(await lstat(next)).isDirectory())
        throw new Error('Invalid LSP installation')
      const entries = await verifyEntries(server, next, version)
      await writeFile(join(next, marker), JSON.stringify({ owner, id, version }), { flag: 'wx' })
      progress('publish')
      await this.checkRoot()
      const current = await this.inspect(server)
      if (current.status !== before.status || current.version !== before.version)
        throw new Error('Installation changed during download')
      const backup = join(staging, 'old')
      if (action === 'update') {
        const pending = join(staging, 'update.json')
        await writeFile(
          pending,
          JSON.stringify({
            owner,
            id,
            stage: basename(staging),
            previous: before.version,
            previousStatus: before.status,
            next: version
          }),
          { flag: 'wx' }
        )
        await rename(pending, journal)
        recorded = true
        await rename(dir, backup)
      }
      try {
        await rename(next, dir)
      } catch (error) {
        if (action === 'update') {
          try {
            await rename(backup, dir)
          } catch (restoreError) {
            staging = undefined // Do not clean up the only remaining copy.
            throw new Error(
              `${text(error)}; restore failed: ${text(restoreError)}; backup: ${backup}`
            )
          }
        }
        throw error
      }
      return { item: this.installed(server, version, entries), warnings }
    } finally {
      if (staging) {
        if (recorded) await rm(journal).catch(warn)
        await rm(staging, { recursive: true, force: true }).catch(warn)
      }
      await lease.release().catch(warn)
    }
  }
}
