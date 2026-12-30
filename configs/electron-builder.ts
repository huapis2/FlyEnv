import type { Configuration } from 'electron-builder'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APPLET as universalApplet } from '../src/shared/Sudo'
import PublishConfig from './publish'
import AfterPack from '../build/afterPack'
import Notarize from '../build/notarize'

// Use the requested macOS target architecture when cross-building; otherwise use the host arch.
const configuredArch = process.env.FLYENV_MAC_BUILD_ARCH
const currentArch =
  configuredArch === 'arm64' || (configuredArch !== 'x64' && process.arch === 'arm64')
    ? 'arm64'
    : 'x64'

// node-pty 自带全部平台的 prebuilds;mac 构建只需当前架构对应的 darwin-* 一个,
// 其余平台(含 Windows 专用的 third_party/conpty)全部裁掉以减小体积。
const ptyKeep = `darwin-${currentArch}`
const otherArch = currentArch === 'arm64' ? 'x64' : 'arm64'
const promptStage = 'dist/mac-sudo-prompt'
const ptyPrebuildExcludes = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
  'win32-arm64',
  'win32-x64'
]
  .filter((d) => d !== ptyKeep)
  .map((d) => `!**/node_modules/node-pty/prebuilds/${d}/**`)

/**
 * one environment
 * envlab
 * Devenvs
 * XDevenvs
 * DevEnvs
 * Onevns
 * DeployLab
 * One Environ
 */
const conf: Configuration = {
  productName: 'FlyEnv',
  executableName: 'FlyEnv',
  buildVersion: '4.21.2',
  electronVersion: '39.8.10',
  appId: 'phpstudy.xpfme.com',
  asar: true,
  directories: {
    output: 'release'
  },
  files: [
    'dist/electron/**/*',
    'dist/render/**/*',
    '!**/node_modules/*/{CHANGELOG.md,README.md,README,readme.md,readme,LICENSE}',
    '!**/node_modules/*/{test,__tests__,tests,powered-test,example,examples}',
    '!**/node_modules/*.d.ts',
    '!**/node_modules/.bin',
    '!**/node_modules/node-pty/build/node_gyp_bins',
    '!**/node_modules/nodejieba/dict',
    '!**/node_modules/7zip-bin/{linux,win}/**',
    `!**/node_modules/7zip-bin/mac/${otherArch}/**`,
    `!**/node_modules/fs-native-extensions/prebuilds/{android-*,ios-*,linux-*,win32-*,darwin-${otherArch}}/**`,
    '!**/node_modules/sudo-prompt/index.js',
    { from: promptStage, to: 'node_modules/sudo-prompt', filter: ['index.js'] },
    ...ptyPrebuildExcludes,
    // third_party/conpty is Windows-only, not needed on macOS
    '!**/node_modules/node-pty/third_party/**'
  ],
  dmg: {
    sign: false,
    window: {
      width: 540,
      height: 380
    },
    contents: [
      {
        x: 410,
        y: 230,
        type: 'link',
        path: '/Applications'
      },
      {
        x: 130,
        y: 230,
        type: 'file'
      }
    ]
  },
  mac: {
    icon: 'build/Icon.icns',
    target: {
      target: 'default',
      // target: 'pkg',
      // 这里通过变量动态设置，确保只打包当前架构
      arch: [currentArch]
      // arch: ['arm64']
    },
    asarUnpack: ['**/*.node', '**/node_modules/sharp/**/*', '**/node_modules/@img/**/*'],
    extendInfo: {
      'Icon file': 'icon.icns',
      CFBundleDisplayName: 'FlyEnv',
      CFBundleExecutable: 'FlyEnv',
      // Sealed installation protocol; fixed bootstrap rejects older signed installers.
      FlyEnvHelperProtocolVersion: 50
    },
    type: 'distribution',
    darkModeSupport: true,
    category: 'public.app-category.developer-tools',
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    hardenedRuntime: true,
    gatekeeperAssess: false
  },
  async beforePack({ packager }) {
    // The transitive sudo-prompt entry embeds an i386/x86_64 applet, even on
    // ARM. Keep its callback API, but package the same universal applet as FlyEnv.
    const root = packager.projectDir
    const source = await readFile(join(root, 'node_modules/sudo-prompt/index.js'), 'utf8')
    const applet = /var APPLET = 'UEsDB[A-Za-z0-9+/=]+';/
    if (!applet.test(source)) throw new Error('Unrecognized sudo-prompt applet format')
    const stage = join(root, promptStage)
    await mkdir(stage, { recursive: true })
    await writeFile(
      join(stage, 'index.js'),
      source.replace(applet, `var APPLET = '${universalApplet}';`)
    )
  },
  afterPack: (...args) => {
    return AfterPack(...args) as any
  },
  afterSign: (...args) => {
    return Notarize(...args)
  },
  publish: [PublishConfig]
}

export default conf
