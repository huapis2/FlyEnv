import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'

const contents = join(process.argv[2] ?? 'release/mac-arm64/FlyEnv.app', 'Contents')
const arch = process.argv[3] ?? 'arm64'
assert.ok(arch === 'arm64' || arch === 'x64')
const cpu = arch === 'arm64' ? 'arm64' : 'x86_64'
const resources = join(contents, 'Resources')
const asar = join(resources, 'app.asar')
const modules = join(resources, 'app.asar.unpacked', 'node_modules')
const temp = mkdtempSync(join(tmpdir(), 'flyenv-mac-arch-'))
const problems: string[] = []
function check(file: string, label: string) {
  const archs = execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8' }).trim()
  if (!archs.split(/\s+/).includes(cpu)) problems.push(`${label}: ${archs}`)
}
try {
  check(join(contents, 'MacOS/FlyEnv'), 'FlyEnv')
  check(join(resources, 'helper/flyenv-helper'), 'Go helper')
  check(join(modules, '7zip-bin/mac', arch, '7za'), '7za')
  check(
    join(modules, 'fs-native-extensions/prebuilds', `darwin-${arch}`, 'fs-native-extensions.node'),
    'native file locks'
  )
  for (const dir of readdirSync(join(modules, '7zip-bin/mac'))) {
    if (dir !== arch) problems.push(`7zip-bin/mac/${dir}`)
  }
  for (const dir of readdirSync(join(modules, 'fs-native-extensions/prebuilds'))) {
    if (dir !== `darwin-${arch}`) problems.push(`fs-native-extensions/prebuilds/${dir}`)
  }
  const prompts = listPackage(asar, { isPack: false }).filter((name) =>
    /\/sudo-prompt\/index\.js$|\/Sudo-[\w-]+\.mjs$/.test(name)
  )
  assert.ok(prompts.some((name) => name.endsWith('/sudo-prompt/index.js')))
  assert.ok(prompts.some((name) => name.includes('/chunks/')))
  assert.ok(prompts.some((name) => name.includes('/fork-chunks/')))
  for (const name of prompts) {
    const source = extractFile(asar, name.slice(1)).toString()
    const encoded = source.match(/UEsDB[A-Za-z0-9+/=]{200,}/)?.[0]
    assert.ok(encoded, `Missing prompt applet: ${name}`)
    const zip = join(temp, 'prompt.zip')
    const binary = join(temp, 'applet')
    writeFileSync(zip, Buffer.from(encoded, 'base64'))
    writeFileSync(binary, execFileSync('/usr/bin/unzip', ['-p', zip, 'Contents/MacOS/applet']))
    check(binary, name)
  }
  assert.deepEqual(problems, [], `Incompatible macOS resources: ${problems.join(', ')}`)
  console.log(
    `macOS ${cpu}: FlyEnv, Go helper, 7za, native file locks and ${prompts.length} authorization applets passed`
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
