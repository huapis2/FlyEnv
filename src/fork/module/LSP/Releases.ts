import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import axios from 'axios'
import compressing from 'compressing'
import { getAxiosProxy } from '../../util/Axios'
import { assetName, type Progress, type ServerSpec } from './Catalog'

const eclipse = 'https://download.eclipse.org/jdtls/milestones/'
type Release = { tag_name: string; assets: { name?: string; digest?: string }[] }

export function releaseAsset(server: ServerSpec, release: Release) {
  const version = release.tag_name
  if (!/^[0-9]+(?:[.-][0-9]+)*$/.test(version)) throw new Error('Invalid release tag')
  const name = assetName(server.id, version, process.platform, process.arch)
  const hash = release.assets
    .find((asset) => asset.name === name)
    ?.digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1]
  if (!name || !hash) throw new Error('No verified release for this platform')
  return {
    version,
    name,
    hash,
    url: `https://github.com/${server.repository}/releases/download/${version}/${name}`
  }
}

export function latestMilestone(html: string) {
  const versions = Array.from(
    html.matchAll(/href=["'](?:\/jdtls\/milestones\/)?(\d+\.\d+\.\d+)\/?["']/g),
    (match) => match[1]
  )
  const latest = versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  if (!latest) throw new Error('No Eclipse JDT LS milestone found')
  return latest
}

async function metadata(server: ServerSpec) {
  const client = axios.create({
    timeout: 30000,
    maxContentLength: 4 * 1024 * 1024,
    proxy: getAxiosProxy()
  })
  if (server.source === 'github') {
    const { data } = await client.get<Release>(
      `https://api.github.com/repos/${server.repository}/releases/latest`
    )
    return releaseAsset(server, data)
  }
  const version = latestMilestone((await client.get<string>(eclipse)).data)
  const base = eclipse + version + '/'
  const files = (await client.get<string>(base)).data
  const name = files.match(/jdt-language-server-\d+\.\d+\.\d+-\d+\.tar\.gz/)?.[0]
  if (!name?.startsWith(`jdt-language-server-${version}-`))
    throw new Error('Invalid JDT LS milestone')
  const url = base + name
  const hash = String((await client.get(url + '.sha256')).data).match(/\b[a-f0-9]{64}\b/i)?.[0]
  if (!hash) throw new Error('Missing JDT LS checksum')
  return { version, name, url, hash }
}

export async function verifyDigest(file: string, expected: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== expected.toLowerCase())
    throw new Error('LSP download checksum mismatch')
}

// Write only ordinary files/directories into an empty staging tree. Never materialize links.
export async function extractArchive(file: string, dir: string, stripRoot = false) {
  if (file.endsWith('.gz') && !file.endsWith('.tar.gz')) {
    await pipeline(
      createReadStream(file),
      createGunzip(),
      createWriteStream(join(dir, 'rust-analyzer'), { flags: 'wx' })
    )
    return
  }
  const zipOptions = { source: file, yauzl: { decodeStrings: true, strictFileNames: true } }
  const archive = file.endsWith('.zip')
    ? new compressing.zip.UncompressStream(zipOptions)
    : new compressing.tgz.UncompressStream({ source: file })
  await new Promise<void>((resolve, reject) => {
    let failed = false
    archive.on('error', reject).on('finish', resolve)
    archive.on(
      'entry',
      (
        header: { name: string; type: string; mode: number },
        stream: NodeJS.ReadableStream,
        next: () => void
      ) => {
        const write = async () => {
          const parts = header.name.split('/').filter((part) => part && part !== '.')
          if (
            /^\/|[\\:\0]/.test(header.name) ||
            parts.includes('..') ||
            !['file', 'directory'].includes(header.type) ||
            (header.mode & 0o170000) === 0o120000
          ) {
            throw new Error('Invalid archive entry')
          }
          if (stripRoot) parts.shift()
          const target = join(dir, ...parts)
          if (header.type === 'directory') {
            stream.resume()
            await mkdir(target, { recursive: true })
          } else {
            await mkdir(dirname(target), { recursive: true })
            await pipeline(
              stream,
              createWriteStream(target, { flags: 'wx', mode: 0o644 | (header.mode & 0o111) })
            )
          }
        }
        if (failed) {
          stream.resume()
          next()
          return
        }
        write().then(next, (error) => {
          failed = true
          stream.resume()
          next()
          reject(error)
        })
      }
    )
  })
}

export async function installRelease(server: ServerSpec, dir: string, progress: Progress) {
  progress('resolve')
  const { version, url, name, hash } = await metadata(server)
  const file = join(dirname(dir), name)
  progress('download')
  let percent = 0
  const response = await axios.get<NodeJS.ReadableStream>(url, {
    proxy: getAxiosProxy(),
    responseType: 'stream',
    timeout: 90000,
    onDownloadProgress: ({ loaded, total }) => {
      if (!total) return
      const value = Math.min(100, Math.floor((100 * loaded) / total))
      if (value > percent) {
        percent = value
        progress(`download:${percent}`)
      }
    }
  })
  await pipeline(response.data, createWriteStream(file, { flags: 'wx' }))
  progress('checksum')
  await verifyDigest(file, hash)
  progress('extract')
  await extractArchive(file, dir, server.id === 'clangd')
  if (process.platform !== 'win32') await chmod(join(dir, server.entries[0]), 0o755)
  return version
}
