import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import { LspManager } from '../src/fork/module/LSP/Manager'
import { installRuby, rubyServer } from '../src/fork/module/LSP/Ruby'
import { loadIsolated } from './helpers/load-isolated'

const base = await realpath(await mkdtemp(join(tmpdir(), "FlyEnv Ruby's test ")))
const windows = process.platform === 'win32'
const runtime = join(base, '100% %RUBY_TEST% !')
let ruby = windows ? join(runtime, basename(process.execPath)) : join(base, 'ruby')
const { id } = rubyServer
const unavailable = createInstaller({ PATH: '' })
const offline = new LspManager(base, unavailable.install, unavailable.requirements)
try {
  const win = await loadIsolated(
    'src/fork/module/LSP/Ruby.ts',
    {},
    { process: { platform: 'win32' } }
  )
  const stage = join(base, 'win32')
  const winRuby = join(stage, '100% %RUBY_TEST% !', 'ruby.exe')
  await mkdir(dirname(winRuby), { recursive: true })
  await writeFile(winRuby, 'fixture', { mode: 0o755 })
  await mkdir(join(stage, 'specifications'), { recursive: true })
  await writeFile(join(stage, 'specifications', 'ruby-lsp-0.26.11.gemspec'), 'fixture')
  await win.installRuby(win.rubyServer, stage, winRuby, async () => '3.3.0')
  const script = await readFile(join(stage, 'ruby-lsp.cmd'), 'utf8')
  // Direct batch invocation parses the executable name once. Each %% yields one literal %.
  const command = /^"((?:[^"%\r\n]|%%)+)"/m.exec(script)
  assert.equal(command?.[1].replaceAll('%%', '%'), winRuby)
  await win.rubyServer.resolveFiles('0.26.11', stage)
  await rm(winRuby)
  await assert.rejects(win.rubyServer.resolveFiles('0.26.11', stage), /interpreter unavailable/)
  assert.equal(id, 'ruby-lsp')
  assert.deepEqual(unavailable.requirements(rubyServer).missing, ['ruby'])
  await assert.rejects(offline.change('install', id), /ruby/)
  await assert.rejects(
    installRuby(rubyServer, base, ruby, async (_, args) => {
      assert.deepEqual(args, ['-e', 'print RUBY_VERSION'])
      return '2.6.10'
    }),
    /Ruby 3\.0/
  )
  // Use Node as a portable stand-in for Ruby to execute the actual published launcher.
  if (windows) await symlink(dirname(process.execPath), runtime, 'junction')
  else await symlink(process.execPath, ruby)
  let version = '0.26.11'
  let omitEntry = false
  const scan = async () => (await offline.list()).find((row) => row.id === id)!
  const gemEntry = (dir: string, release: string) =>
    join(dir, 'gems', `ruby-lsp-${release}`, 'exe', id)
  const manager = new LspManager(base, (server, dir) =>
    installRuby(server, dir, ruby, async (bin, args, env) => {
      assert.equal(bin, ruby)
      assert.equal(env!.GEM_HOME, dir)
      assert.equal(env!.GEM_PATH, dir)
      assert.equal(env!.HOME, dirname(dir))
      assert.equal(dirname(env!.GEM_SPEC_CACHE!), dirname(dir))
      if (args.includes('print RUBY_VERSION')) return '3.3.0'
      assert(args.includes('--norc'))
      assert(args.includes('--remote'))
      assert(args.includes('--clear-sources'))
      assert.equal(args[args.indexOf('--source') + 1], 'https://rubygems.org')
      assert.equal(args[args.indexOf('--install-dir') + 1], dir)
      assert.equal(args[args.indexOf('--bindir') + 1], join(dir, 'bin'))
      assert(args.includes('ruby-lsp'))
      await mkdir(join(dir, 'bin'))
      await writeFile(
        join(dir, 'bin', id),
        `const { GEM_HOME, GEM_PATH } = process.env
         console.log(JSON.stringify([GEM_HOME, GEM_PATH, process.cwd(), ...process.argv.slice(2)]))`,
        { mode: 0o755 }
      )
      await mkdir(join(dir, 'specifications'))
      await writeFile(join(dir, 'specifications', `ruby-lsp-${version}.gemspec`), 'fixture')
      const entry = gemEntry(dir, version)
      await mkdir(dirname(entry), { recursive: true })
      if (!omitEntry) await writeFile(entry, 'fixture', { mode: 0o755 })
      return ''
    })
  )
  const { item } = await manager.change('install', id)
  assert.equal(item.version, version)
  assert.deepEqual(item.commands, [
    { path: join(base, 'lsp', id, windows ? 'ruby-lsp.cmd' : id), args: [] }
  ])
  version = 'unexpected'
  await assert.rejects(manager.change('update', id), /Ruby LSP/)
  version = '0.26.12'
  omitEntry = true
  await assert.rejects(manager.change('update', id), { code: 'ENOENT' })
  const before = await scan()
  assert.equal(before.status, 'installed')
  assert.equal(before.version, item.version)
  assert.deepEqual(before.commands, item.commands)
  const [{ path }] = before.commands
  const { stdout } = await promisify(execFile)(
    windows ? 'cmd.exe' : path,
    windows ? ['/d', '/s', '/c', `""${path}" "two words""`] : ['two words'],
    {
      cwd: base,
      env: { ...process.env, GEM_HOME: base, GEM_PATH: base },
      windowsVerbatimArguments: windows,
      timeout: 5000
    }
  )
  const [home, lookup, cwd, arg] = JSON.parse(stdout)
  assert.equal(await realpath(home), item.directory)
  assert.equal(await realpath(lookup), item.directory)
  assert.equal(cwd, base)
  assert.equal(arg, 'two words')

  // A different Ruby on PATH cannot repair an existing launcher's absolute binding.
  await rm(windows ? runtime : ruby)
  const replacement = join(base, 'replacement')
  await mkdir(replacement)
  ruby = join(replacement, windows ? 'ruby.exe' : 'ruby')
  await writeFile(ruby, 'fixture', { mode: 0o755 })
  const available = createInstaller({ PATH: replacement })
  const alternate = new LspManager(base, available.install, available.requirements)
  const unbound = (await alternate.list()).find((row) => row.id === id)!
  assert.deepEqual(unbound.missing, [])
  assert.equal(unbound.status, 'broken')
  assert.equal(unbound.version, item.version)
  assert.deepEqual(unbound.commands, [])
  assert(!unbound.problem?.includes(base))
  omitEntry = false
  version = item.version
  await manager.change('update', id)
  assert.equal((await scan()).status, 'installed')
  version = '0.26.12'

  await rm(gemEntry(item.directory, item.version))
  const damaged = await scan()
  assert.equal(damaged.status, 'broken')
  assert.equal(damaged.version, item.version)
  assert.deepEqual(damaged.commands, [])
  await manager.change('update', id)
  const repaired = await scan()
  assert.equal(repaired.status, 'installed')
  assert.equal(repaired.version, version)
  assert.deepEqual(repaired.commands, item.commands)
  await writeFile(join(item.directory, 'specifications', `ruby-lsp-${version}.gemspec`), '')
  const truncated = await scan()
  assert.equal(truncated.status, 'broken')
  assert.deepEqual(truncated.commands, [])
  await manager.change('update', id)
  assert.equal((await scan()).status, 'installed')
  const generated = await readFile(path, 'utf8')
  await writeFile(path, generated + 'unexpected launcher contents')
  const modified = await scan()
  assert.equal(modified.status, 'broken')
  assert.deepEqual(modified.commands, [])
  assert(!modified.problem?.includes('unexpected launcher contents'))
  await writeFile(path, generated)
  assert.equal((await scan()).status, 'installed')
  if (!windows) {
    await chmod(ruby, 0o644)
    assert.equal((await scan()).status, 'broken')
    await chmod(ruby, 0o755)
  }
  await writeFile(ruby, '')
  assert.equal((await scan()).status, 'broken')
  await assert.rejects(
    async () => rubyServer.resolveFiles!('../invalid', item.directory),
    /Invalid Ruby LSP/
  )
  await offline.change('uninstall', id)
  assert.deepEqual(await readdir(join(base, 'lsp')), ['.ruby-lsp.lock'])
  console.log('LSP RubyGems isolation, update recovery and offline removal passed')
} finally {
  await rm(base, { recursive: true, force: true })
}
