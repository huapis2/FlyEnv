import { constants } from 'node:fs'
import { access, lstat, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { ServerSpec } from './Catalog'
import type { Run } from './Installer'

const windows = process.platform === 'win32'
export const rubyServer: ServerSpec = {
  id: 'ruby-lsp',
  name: 'Ruby LSP',
  language: 'Ruby',
  source: 'gem',
  entries: [windows ? 'ruby-lsp.cmd' : 'ruby-lsp'],
  async resolveFiles(version, directory) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid Ruby LSP version')
    await checkLauncher(join(directory, this.entries[0]))
    return {
      entries: this.entries,
      readable: [
        'bin/ruby-lsp',
        `specifications/ruby-lsp-${version}.gemspec`,
        `gems/ruby-lsp-${version}/exe/ruby-lsp`
      ]
    }
  }
}

// Check only our generated launcher. The gem may depend on the installed Ruby's ABI,
// so finding a different interpreter on PATH cannot validate the original binding.
async function checkLauncher(file: string) {
  const invalid = new Error('Invalid Ruby LSP launcher')
  const info = await lstat(file)
  if (!info.isFile() || info.size > 256 * 1024) throw invalid
  const script = await readFile(file, 'utf8')
  const ruby = windows
    ? /^"([^"\r\n]+)"/m.exec(script)?.[1].replaceAll('%%', '%')
    : /^exec '(.+)' /m.exec(script)?.[1].replaceAll("'\\''", "'")
  if (!ruby || !isAbsolute(ruby) || launcher(ruby) !== script) throw invalid
  try {
    const runtime = await stat(ruby)
    if (!runtime.isFile() || !runtime.size) throw invalid
    await access(ruby, constants.X_OK)
  } catch {
    throw new Error('Ruby LSP interpreter unavailable')
  }
}

// Gem's binstub needs its gem repository even when the editor starts in another project.
// Resolve that repository relative to the launcher after the manager publishes the stage.
function launcher(ruby: string) {
  if (windows) {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'set "GEM_HOME=%~dp0."',
      'set "GEM_PATH=%GEM_HOME%"',
      `"${ruby.replaceAll('%', '%%')}" "%~dp0bin\\ruby-lsp" %*`,
      ''
    ].join('\r\n')
  }
  return `#!/bin/sh
GEM_HOME=$(CDPATH= cd -P "$(dirname "$0")" && pwd -P) || exit 1
export GEM_HOME GEM_PATH="$GEM_HOME"
exec '${ruby.replaceAll("'", "'\\''")}' "$GEM_HOME/bin/ruby-lsp" "$@"
`
}

export async function installRuby(server: ServerSpec, dir: string, ruby: string, run: Run) {
  const stage = dirname(dir)
  const env = {
    GEM_HOME: dir,
    GEM_PATH: dir,
    GEM_SPEC_CACHE: join(stage, 'gem-cache'),
    HOME: stage,
    USERPROFILE: stage,
    XDG_CACHE_HOME: join(stage, 'cache'),
    XDG_CONFIG_HOME: join(stage, 'config'),
    XDG_DATA_HOME: join(stage, 'data'),
    RUBYOPT: undefined,
    RUBYLIB: undefined,
    RUBYGEMS_GEMDEPS: undefined,
    BUNDLE_GEMFILE: undefined
  }
  const runtime = await run(ruby, ['-e', 'print RUBY_VERSION'], env)
  if (!/^\d+\.\d+\.\d+$/.test(runtime) || Number.parseInt(runtime, 10) < 3)
    throw new Error('Ruby 3.0+ required')
  await run(
    ruby,
    [
      '-rrubygems/gem_runner',
      '-e',
      'Gem::GemRunner.new.run(ARGV)',
      '--',
      'install',
      server.id,
      '--norc',
      '--remote',
      '--clear-sources',
      '--source',
      'https://rubygems.org',
      '--no-document',
      '--install-dir',
      dir,
      '--bindir',
      join(dir, 'bin')
    ],
    env
  )
  const specs = await readdir(join(dir, 'specifications'))
  const matches = specs.flatMap(
    (spec) => /^ruby-lsp-(\d+\.\d+\.\d+)\.gemspec$/.exec(spec)?.[1] ?? []
  )
  if (matches.length !== 1) throw new Error('Invalid Ruby LSP installation')
  await writeFile(join(dir, server.entries[0]), launcher(ruby), { flag: 'wx', mode: 0o755 })
  return matches[0]
}
