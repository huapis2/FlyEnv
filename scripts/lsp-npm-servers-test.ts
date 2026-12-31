import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LspItem } from '../src/fork/module/LSP/Catalog'
import { createInstaller } from '../src/fork/module/LSP/Installer'
import { LspManager } from '../src/fork/module/LSP/Manager'
import { npmServers } from '../src/fork/module/LSP/Npm'

// Published package names and CLI names often differ. Use the upstream bin names
// as fixtures so the manager must verify and publish the right command.
type Fixture = {
  language: string
  bins: string[]
  args?: string[]
  dependencies?: string[]
}
const fixtures: Record<string, Fixture> = {
  'typescript-language-server': {
    language: 'TypeScript / JavaScript',
    bins: ['typescript-language-server'],
    dependencies: ['typescript@6']
  },
  pyright: { language: 'Python', bins: ['pyright-langserver'] },
  intelephense: { language: 'PHP', bins: ['intelephense'] },
  '@vue/language-server': {
    language: 'Vue',
    bins: ['vue-language-server'],
    dependencies: ['typescript@6']
  },
  'vscode-langservers-extracted': {
    language: 'HTML / CSS / JSON',
    bins: [
      'vscode-html-language-server',
      'vscode-css-language-server',
      'vscode-json-language-server'
    ]
  },
  'yaml-language-server': { language: 'YAML', bins: ['yaml-language-server'] },
  'bash-language-server': {
    language: 'Bash / Shell',
    bins: ['bash-language-server'],
    args: ['start']
  },
  'sql-language-server': {
    language: 'SQL',
    bins: ['sql-language-server'],
    args: ['up', '--method', 'stdio'],
    dependencies: ['vscode-languageserver-protocol@3.17.5']
  },
  'dockerfile-language-server-nodejs': { language: 'Dockerfile', bins: ['docker-langserver'] },
  '@microsoft/compose-language-service': {
    language: 'Docker Compose',
    bins: ['docker-compose-langserver']
  },
  'remark-language-server': { language: 'Markdown', bins: ['remark-language-server'] },
  'graphql-language-service-cli': {
    language: 'GraphQL',
    bins: ['graphql-lsp'],
    args: ['server', '-m', 'stream'],
    dependencies: ['graphql@16']
  },
  'svelte-language-server': {
    language: 'Svelte',
    bins: ['svelteserver'],
    dependencies: ['svelte@5', 'typescript@6']
  },
  '@astrojs/language-server': {
    language: 'Astro',
    bins: ['astro-ls'],
    dependencies: ['typescript@6']
  },
  '@tailwindcss/language-server': {
    language: 'Tailwind CSS',
    bins: ['tailwindcss-language-server']
  },
  '@prisma/language-server': { language: 'Prisma', bins: ['prisma-language-server'] },
  '@mdx-js/language-server': { language: 'MDX', bins: ['mdx-language-server'] },
  'vim-language-server': { language: 'Vim script', bins: ['vim-language-server'] }
}
assert.deepEqual(
  npmServers.map((server) => server.packages?.[0]).sort(),
  Object.keys(fixtures).sort()
)
assert.equal(new Set(npmServers.map((server) => server.id)).size, npmServers.length)
const base = await mkdtemp(join(tmpdir(), 'lsp npm servers '))
const suffix = process.platform === 'win32' ? '.cmd' : ''
try {
  if (process.platform !== 'win32') {
    // A linked Node distribution can provide a readable npm CLI without a PATH npm.
    const bin = join(base, 'distribution', 'bin')
    const cli = join(base, 'distribution', 'lib', 'node_modules', 'npm', 'bin')
    await mkdir(bin, { recursive: true })
    await mkdir(cli, { recursive: true })
    await writeFile(join(bin, 'node'), '#!/bin/sh\nexit 42\n', { mode: 0o755 })
    await symlink(join(bin, 'node'), join(base, 'node'))
    await writeFile(join(cli, 'npm-cli.js'), 'process.exit(42)', { mode: 0o644 })
    const installer = createInstaller({ PATH: base })
    assert.deepEqual(installer.requirements(npmServers[0]).missing, [])
  }
  let omitJson = false
  const commands = new Map<string, LspItem['commands']>()
  const manager = new LspManager(base, async (server, dir) => {
    const pkg = server.packages?.[0]
    assert.ok(pkg)
    const bin = join(dir, 'node_modules', '.bin')
    await mkdir(bin, { recursive: true })
    for (const name of fixtures[pkg].bins) {
      if (omitJson && name === 'vscode-json-language-server') continue
      await writeFile(join(bin, name + suffix), 'fixture', { mode: 0o755 })
    }
    return omitJson ? '2.0.0' : '1.0.0'
  })
  for (const server of npmServers) {
    const pkg = server.packages?.[0]
    assert.ok(pkg)
    const { language, bins, args = ['--stdio'], dependencies = [] } = fixtures[pkg]
    assert.equal(server.language, language)
    assert.equal(server.source, 'npm')
    assert.deepEqual(server.packages, [pkg, ...dependencies])
    const { item } = await manager.change('install', server.id)
    assert.deepEqual(
      item.commands,
      bins.map((bin) => ({
        path: join(item.directory, 'node_modules', '.bin', bin + suffix),
        args
      }))
    )
    commands.set(item.id, item.commands)
  }
  // The VS Code bundle is one install. An incomplete replacement must preserve all three commands.
  omitJson = true
  await assert.rejects(
    manager.change('update', 'vscode-langservers-extracted'),
    /vscode-json-language-server/
  )
  // Losing Node after installation blocks updates but must not block cleanup.
  const missing = createInstaller({ PATH: '' })
  const offline = new LspManager(base, missing.install, missing.requirements)
  await assert.rejects(offline.change('update', 'graphql-lsp'), /Requirements: node, npm/)
  const rescanned = (await offline.list()).filter((item) => item.source === 'npm')
  assert.equal(rescanned.length, npmServers.length)
  for (const row of rescanned) {
    assert.equal(row.status, 'installed', row.id)
    assert.equal(row.version, '1.0.0', row.id)
    assert.deepEqual(row.commands, commands.get(row.id), row.id)
    assert.deepEqual(row.missing, ['node', 'npm'], row.id)
    assert.equal((await offline.change('uninstall', row.id)).item.status, 'missing')
  }
  console.log(
    'LSP npm servers: package mappings, dependencies, CLI arguments, update rollback, rescan and uninstall without Node'
  )
} finally {
  await rm(base, { recursive: true, force: true })
}
