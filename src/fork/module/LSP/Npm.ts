import type { ServerSpec } from './Catalog'

const suffix = process.platform === 'win32' ? '.cmd' : ''
function npm(
  id: string,
  name: string,
  language: string,
  {
    bins = [id],
    packages = [id],
    args
  }: { bins?: string[]; packages?: string[]; args?: string[] } = {}
): ServerSpec {
  return {
    id,
    name,
    language,
    source: 'npm',
    packages,
    entries: bins.map((bin) => `node_modules/.bin/${bin}${suffix}`),
    args
  }
}

export const npmServers: ServerSpec[] = [
  npm('typescript-language-server', 'TypeScript Language Server', 'TypeScript / JavaScript', {
    packages: ['typescript-language-server', 'typescript@6']
  }),
  npm('pyright', 'Pyright', 'Python', { bins: ['pyright-langserver'] }),
  npm('intelephense', 'Intelephense', 'PHP'),
  npm('vue-language-server', 'Vue Language Server', 'Vue', {
    // The CLI requires TypeScript at startup even when npm omits peer dependencies.
    packages: ['@vue/language-server', 'typescript@6']
  }),
  npm('vscode-langservers-extracted', 'VS Code Language Servers', 'HTML / CSS / JSON', {
    bins: [
      'vscode-html-language-server',
      'vscode-css-language-server',
      'vscode-json-language-server'
    ]
  }),
  npm('yaml-language-server', 'YAML Language Server', 'YAML'),
  npm('bash-language-server', 'Bash Language Server', 'Bash / Shell', { args: ['start'] }),
  npm('sql-language-server', 'SQL Language Server', 'SQL', {
    // 1.7.1 imports lib/common/protocol, which is private in protocol 3.18.
    packages: ['sql-language-server', 'vscode-languageserver-protocol@3.17.5'],
    args: ['up', '--method', 'stdio']
  }),
  npm('dockerfile-language-server-nodejs', 'Dockerfile Language Server', 'Dockerfile', {
    bins: ['docker-langserver']
  }),
  npm('docker-compose-language-server', 'Docker Compose Language Server', 'Docker Compose', {
    packages: ['@microsoft/compose-language-service'],
    bins: ['docker-compose-langserver']
  }),
  npm('remark-language-server', 'Remark Language Server', 'Markdown'),
  npm('graphql-lsp', 'GraphQL Language Server', 'GraphQL', {
    packages: ['graphql-language-service-cli', 'graphql@16'],
    args: ['server', '-m', 'stream']
  }),
  npm('svelte-language-server', 'Svelte Language Server', 'Svelte', {
    packages: ['svelte-language-server', 'svelte@5', 'typescript@6'],
    bins: ['svelteserver']
  }),
  npm('astro-language-server', 'Astro Language Server', 'Astro', {
    packages: ['@astrojs/language-server', 'typescript@6'],
    bins: ['astro-ls']
  }),
  npm('tailwindcss-language-server', 'Tailwind CSS Language Server', 'Tailwind CSS', {
    packages: ['@tailwindcss/language-server']
  }),
  npm('prisma-language-server', 'Prisma Language Server', 'Prisma', {
    packages: ['@prisma/language-server']
  }),
  npm('mdx-language-server', 'MDX Language Server', 'MDX', {
    packages: ['@mdx-js/language-server']
  }),
  npm('vim-language-server', 'Vim Language Server', 'Vim script')
]
