import { dotnetServers } from './Dotnet'
import { npmServers } from './Npm'
import { rubyServer } from './Ruby'

export type Action = 'install' | 'update' | 'uninstall'
export type Progress = (message: string) => void
type ServerFiles = {
  entries: string[]
  readable?: string[]
  executable?: string[]
}
export type ServerSpec = {
  id: string
  name: string
  language: string
  source: 'npm' | 'go' | 'github' | 'eclipse' | 'dotnet' | 'gem' | 'sdk'
  entries: string[]
  resolveFiles?: (version: string, directory: string) => ServerFiles | Promise<ServerFiles>
  args?: string[]
  packages?: string[]
  repository?: string
}
export type LspItem = Pick<ServerSpec, 'id' | 'name' | 'language' | 'source'> & {
  status: 'missing' | 'installed' | 'broken' | 'unknown' | 'detected'
  directory: string
  commands: { path: string; args: string[] }[]
  version?: string
  problem?: string
  requires: string[]
  missing: string[]
  unsupported: boolean
}
export type ChangeResult = { item: LspItem; warnings: string[] }

const windows = process.platform === 'win32'
const exe = windows ? '.exe' : ''
export const catalog: ServerSpec[] = [
  ...npmServers,
  ...dotnetServers,
  rubyServer,
  { id: 'gopls', name: 'gopls', language: 'Go', source: 'go', entries: [`gopls${exe}`] },
  {
    id: 'rust-analyzer',
    name: 'rust-analyzer',
    language: 'Rust',
    source: 'github',
    repository: 'rust-lang/rust-analyzer',
    entries: [`rust-analyzer${exe}`]
  },
  {
    id: 'clangd',
    name: 'clangd',
    language: 'C / C++',
    source: 'github',
    repository: 'clangd/clangd',
    entries: [`bin/clangd${exe}`]
  },
  {
    id: 'lua-language-server',
    name: 'Lua Language Server',
    language: 'Lua',
    source: 'github',
    repository: 'LuaLS/lua-language-server',
    entries: [`bin/lua-language-server${exe}`]
  },
  {
    id: 'kotlin-lsp',
    name: 'Kotlin Language Server',
    language: 'Kotlin',
    source: 'github',
    repository: 'Kotlin/kotlin-lsp',
    entries: [`bin/intellij-server${exe}`],
    args: ['--stdio']
  },
  {
    id: 'zls',
    name: 'Zig Language Server',
    language: 'Zig',
    source: 'github',
    repository: 'zigtools/zls',
    entries: [`zls${exe}`]
  },
  {
    id: 'jdtls',
    name: 'Eclipse JDT LS',
    language: 'Java',
    source: 'eclipse',
    entries: [`bin/jdtls${windows ? '.bat' : ''}`]
  },
  // These commands ship with the toolchain. Only resolve them on PATH.
  {
    id: 'dart-language-server',
    name: 'Dart Analysis Server',
    language: 'Dart / Flutter',
    source: 'sdk',
    entries: ['dart'],
    args: ['language-server', '--protocol=lsp']
  },
  {
    id: 'sourcekit-lsp',
    name: 'SourceKit-LSP',
    language: 'Swift / Objective-C',
    source: 'sdk',
    entries: ['sourcekit-lsp']
  },
  {
    id: 'deno-lsp',
    name: 'Deno Language Server',
    language: 'Deno / TypeScript / JavaScript',
    source: 'sdk',
    entries: ['deno'],
    args: ['lsp']
  }
]

export function assetName(id: string, version: string, platform: string, arch: string) {
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) return
  const win = platform === 'win32'
  if (id === 'kotlin-lsp') {
    const suffix = win ? 'win.zip' : platform === 'darwin' ? 'sit' : 'tar.gz'
    return `kotlin-server-${version}${arch === 'arm64' ? '-aarch64' : ''}.${suffix}`
  }
  if (id === 'zls') {
    const suffix = win ? 'windows.zip' : platform === 'darwin' ? 'macos.tar.xz' : 'linux.tar.xz'
    return `zls-${arch === 'arm64' ? 'aarch64' : 'x86_64'}-${suffix}`
  }
  if (id === 'rust-analyzer') {
    const triple = win
      ? 'pc-windows-msvc.zip'
      : platform === 'darwin'
        ? 'apple-darwin.gz'
        : 'unknown-linux-gnu.gz'
    return `rust-analyzer-${arch === 'arm64' ? 'aarch64' : 'x86_64'}-${triple}`
  }
  if (id === 'clangd' && (arch === 'x64' || platform === 'darwin')) {
    return `clangd-${win ? 'windows' : platform === 'darwin' ? 'mac' : 'linux'}-${version}.zip`
  }
  if (id === 'lua-language-server' && !(win && arch === 'arm64')) {
    return `lua-language-server-${version}-${platform}-${arch}.${win ? 'zip' : 'tar.gz'}`
  }
  return undefined
}
