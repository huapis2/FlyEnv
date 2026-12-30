export type Action = 'install' | 'update' | 'uninstall'
export type Progress = (message: string) => void
export type ServerSpec = {
  id: string
  name: string
  language: string
  source: 'npm' | 'go' | 'github' | 'eclipse'
  entries: string[]
  packages?: string[]
  repository?: string
}
export type LspItem = Pick<ServerSpec, 'id' | 'name' | 'language' | 'source'> & {
  status: 'missing' | 'installed' | 'broken' | 'unknown'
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
const npm = (
  id: string,
  name: string,
  language: string,
  bins = [id],
  packages = [id]
): ServerSpec => ({
  id,
  name,
  language,
  source: 'npm',
  packages,
  entries: bins.map((bin) => `node_modules/.bin/${bin}${windows ? '.cmd' : ''}`)
})
const exe = windows ? '.exe' : ''
export const catalog: ServerSpec[] = [
  npm(
    'typescript-language-server',
    'TypeScript Language Server',
    'TypeScript / JavaScript',
    ['typescript-language-server'],
    ['typescript-language-server', 'typescript@6']
  ),
  npm('pyright', 'Pyright', 'Python', ['pyright-langserver']),
  npm('intelephense', 'Intelephense', 'PHP'),
  npm(
    'vue-language-server',
    'Vue Language Server',
    'Vue',
    ['vue-language-server'],
    ['@vue/language-server']
  ),
  npm('vscode-langservers-extracted', 'VS Code Language Servers', 'HTML / CSS / JSON', [
    'vscode-html-language-server',
    'vscode-css-language-server',
    'vscode-json-language-server'
  ]),
  npm('yaml-language-server', 'YAML Language Server', 'YAML'),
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
    id: 'jdtls',
    name: 'Eclipse JDT LS',
    language: 'Java',
    source: 'eclipse',
    entries: [`bin/jdtls${windows ? '.bat' : ''}`]
  }
]

export function assetName(id: string, version: string, platform: string, arch: string) {
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) return
  const win = platform === 'win32'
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
