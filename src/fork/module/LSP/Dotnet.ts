import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import type { ServerSpec } from './Catalog'
import type { Run } from './Installer'

const toolVersion = /^\d+\.\d+\.\d+(?:\.\d+)?$/

// Use the SDK's selected target. Other frameworks may contain only a placeholder.
async function toolFiles(this: ServerSpec, version: string, directory: string) {
  const invalid = new Error('Invalid .NET tool payload')
  if (!toolVersion.test(version)) throw invalid
  const root = await realpath(directory)
  const store = join('.store', this.id, version)
  const folder = join(root, store)
  if ((await realpath(folder)) !== folder) throw invalid
  const rid = 'project.assets.ridpackage.json'
  const platform = (await readdir(folder)).includes(rid)
  const assets = join(store, platform ? rid : 'project.assets.json')
  const read = async (file: string) => {
    const path = join(root, file)
    if ((await realpath(path)) !== path) throw invalid
    const info = await lstat(path)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) throw invalid
    return readFile(path, 'utf8')
  }
  const raw = await read(assets)
  let targets
  try {
    targets = JSON.parse(raw.trimStart()).targets
  } catch {
    throw invalid
  }
  const groups = Object.values<Record<string, { tools: object }>>(targets ?? {})
  const [target] = groups
  if (groups.length !== 1 || !target || Object.keys(target).length !== 1) throw invalid
  const [pkg] = Object.keys(target)
  if (platform) {
    if (!pkg.startsWith(this.id + '.') || !/^[\w.-]+\/\d+\.\d+\.\d+(?:\.\d+)?$/.test(pkg))
      throw invalid
  } else if (pkg !== this.id + '/' + version) throw invalid
  const files = Object.keys(target[pkg]?.tools ?? {}).map((file) => file.replaceAll('\\', '/'))
  const settings = files.find((file) =>
    /^tools\/\w[\w.-]*\/\w[\w.-]*\/DotnetToolSettings\.xml$/.test(file)
  )
  if (!settings) throw invalid
  const config = join(store, pkg, settings)
  const parser = new XMLParser({ ignoreAttributes: false, processEntities: false })
  const xml = await read(config)
  let command
  try {
    command = parser.parse(xml, true).DotNetCliTool?.Commands?.Command
  } catch {
    throw invalid
  }
  const entry = command?.['@_EntryPoint']
  const runner = command?.['@_Runner']
  // Tool settings can be executable on disk but are never a command.
  if (
    command?.['@_Name'] !== this.id ||
    (runner !== 'dotnet' && runner !== 'executable') ||
    !/^\w[\w.-]*$/.test(entry ?? '') ||
    entry === 'DotnetToolSettings.xml' ||
    (runner === 'dotnet') !== /\.dll$/i.test(entry) ||
    !files.includes(settings.replace('DotnetToolSettings.xml', entry))
  )
    throw invalid
  // The SDK creates a .cmd launcher for native tools on Windows, and an .exe for DLLs.
  const native = runner === 'executable'
  const suffix = process.platform === 'win32' ? (native ? '.cmd' : '.exe') : ''
  const payload = join(dirname(config), entry)
  return {
    entries: [this.entries[0] + suffix],
    readable: native ? [] : [payload],
    executable: native ? [payload] : []
  }
}

export const dotnetServers: ServerSpec[] = [
  {
    id: 'csharp-ls',
    name: 'C# Language Server',
    language: 'C#',
    source: 'dotnet',
    entries: ['csharp-ls'],
    resolveFiles: toolFiles,
    args: ['server', '--stdio']
  },
  {
    id: 'fsautocomplete',
    name: 'FsAutoComplete',
    language: 'F#',
    source: 'dotnet',
    entries: ['fsautocomplete'],
    resolveFiles: toolFiles
  }
]

export async function installDotnet(server: ServerSpec, dir: string, dotnet: string, run: Run) {
  // Keep the shim and its sibling .store together. Only dir is published by LspManager.
  const stage = dirname(dir)
  const env = {
    DOTNET_CLI_HOME: join(stage, 'dotnet-home'),
    DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: '0',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: '0',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
    DOTNET_NOLOGO: '1',
    NUGET_PACKAGES: join(stage, 'nuget-packages'),
    NUGET_HTTP_CACHE_PATH: join(stage, 'nuget-cache')
  }
  // Older SDKs can install the FsAutoComplete placeholder instead of the server.
  const minimum = server.id === 'csharp-ls' ? 11 : 10
  const reported = (await run(dotnet, ['--version'], env)).trim()
  const sdk = reported.match(/^(\d+)\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/)
  if (!sdk || Number(sdk[1]) < minimum) throw new Error(`.NET SDK ${minimum}+ required`)

  const path = ['--tool-path', dir]
  await run(
    dotnet,
    ['tool', 'install', server.id, ...path, '--source', 'https://api.nuget.org/v3/index.json'],
    env
  )
  const output = await run(dotnet, ['tool', 'list', ...path, '--format', 'json'], env)
  let metadata
  try {
    metadata = JSON.parse(output)
  } catch {
    // JSON parse errors can include raw CLI output.
    throw new Error('Invalid .NET tool metadata')
  }
  const tool = metadata?.data?.[0]
  if (
    metadata?.version !== 1 ||
    !Array.isArray(metadata?.data) ||
    metadata.data.length !== 1 ||
    tool?.packageId !== server.id ||
    !Array.isArray(tool.commands) ||
    !tool.commands.includes(server.id) ||
    typeof tool.version !== 'string' ||
    !toolVersion.test(tool.version)
  )
    throw new Error('Invalid .NET tool metadata')
  return tool.version as string
}
