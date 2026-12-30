import assert from 'node:assert/strict'
import test from 'node:test'
import * as vue from 'vue'
import { loadIsolated } from './helpers/load-isolated'
import { ForkPromise } from '../src/shared/ForkPromise'
import { mergeProcessOptions } from '../src/shared/process-options'
import * as serviceStop from '../src/render/core/ServiceStop'
import { timeOperation } from '../src/shared/OperationTiming'

const processTools = await loadIsolated(
  'src/shared/child-process.ts',
  {
    './process-options': { mergeProcessOptions },
    './EnvSync': { sync: async () => ({}) },
    '@shared/utils': { isMacOS: () => false },
    '@shared/ForkPromise': { ForkPromise },
    './fs-extra': {},
    './OperationTiming': { timeOperation }
  },
  { Buffer }
)
for (const key of ['spawnPromise', 'spawnPromiseWithEnv', 'spawnPromiseWithStdin']) {
  test(`${key}: only a full normal exit is successful`, async () => {
    const run = async (program: string) =>
      processTools[key](process.execPath, ['-e', program], { shell: false })
    assert.equal((await run(`process.stdout.write('done')`)).stdout, 'done')
    await assert.rejects(run('process.exit(7)'))
    await assert.rejects(run(`process.kill(process.pid,'SIGTERM')`))
  })
}

async function fixture(custom: boolean) {
  const calls: string[] = []
  let mod: any
  const common = {
    vue,
    '@/core/ServiceStop': serviceStop,
    '@/components/ServiceManager/EXT/store': {},
    '@/util/Element': {},
    '@/store/brew': { BrewStore: () => ({ module: () => mod }) },
    '@/store/app': {
      AppStore: () => ({
        serverCurrent: () => ({ current: { path: '/mock', version: '1', bin: '/mock/server' } })
      })
    },
    '@/util/ForkTerminalRequest': {
      forkTerminalRequest: async (_c: string, [method]: string[]) => {
        calls.push(method)
        return { code: 0, data: { 'APP-Service-Start-PID': 12345 } }
      },
      isPositiveHostPid: (pid: number) => pid > 0
    },
    '@/util/mcpServiceStatus': {
      beginServiceStatusPending: () => () => {},
      noteServiceStatusRevision: () => {}
    },
    '@lang/index': { I18nT: (k: string) => k }
  }
  if (custom) {
    const { ModuleCustomer } = await loadIsolated(
      'src/render/core/ModuleCustomer.ts',
      { ...common, '@/core/Module': { AppCustomerModule: {} }, 'element-plus': {} },
      { window: { Server: { isWindows: false } } }
    )
    mod = vue.reactive(
      new ModuleCustomer({
        id: 'mockModule',
        isService: true,
        isOnlyRunOne: true,
        item: [{ id: 'one' }],
        currentItemID: 'one'
      })
    )
    return { mod, item: mod.item[0], calls }
  }
  const { ModuleInstalledItem } = await loadIsolated(
    'src/render/core/Module/ModuleInstalledItem.ts',
    common,
    { setTimeout: (cb: () => void) => setTimeout(cb, 500) }
  )
  const { Module } = await loadIsolated('src/render/core/Module/Module.ts', {
    ...common,
    '@/util/IPC': {},
    '@/core/Module/ModuleInstalledItem': { ModuleInstalledItem },
    '@/core/Module/ModuleHomebrewItem': {},
    '@/core/Module/ModuleMacportsItem': {},
    '@/core/Module/ModuleStaticItem': {},
    '@/core/Module/ModuleSdkmanItem': {},
    '@/util/Brew': {},
    '@/util/InstalledVersionNote': {},
    './syncStaticInstalledFlags': {},
    '@/core/DataDirectoryStartup': {},
    '@/util/NodeFn': {}
  })
  mod = vue.reactive(new Module())
  mod.typeFlag = 'nginx'
  const item = vue.reactive(
    new ModuleInstalledItem({ path: '/mock', version: '1', bin: '/mock/server', typeFlag: 'nginx' })
  )
  item._onStart = mod.onItemStart.bind(mod)
  mod.installed = [item]
  return { mod, item, calls }
}

for (const custom of [false, true]) {
  test(`${custom ? 'custom' : 'normal'} service: same-tick start/stop finishes in order and coalesces duplicates`, async () => {
    const { item, mod, calls } = await fixture(custom)
    const start = item.start(),
      stop = item.stop(),
      again = item.stop()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('start and stop are waiting on each other')),
          1000
        )
      })
      assert.deepEqual(await Promise.race([Promise.all([start, stop, again]), timeout]), [
        true,
        true,
        true
      ])
      assert.deepEqual(calls, ['startService', 'stopService'])
      assert.equal(item.run, false)
      assert.equal(mod.starting, false)
      assert.equal(await item.start(), true)
      assert.deepEqual(await Promise.all([item.stop(), item.start()]), [true, true])
      assert.deepEqual(calls.slice(2), ['startService', 'stopService', 'startService'])
      assert.equal(item.run, true)
    } finally {
      clearTimeout(timer)
    }
  })
}

for (const custom of [false, true]) {
  test(`${custom ? 'custom' : 'normal'} service: preflight failure reaches queued stop and allows retry`, async () => {
    const { item, calls } = await fixture(custom)
    const onStart = item._onStart
    item._onStart = async () => {
      throw new Error('preflight failed')
    }
    const [started, stopped] = await Promise.all([item.start(), item.stop()])
    assert.match(String(started), /preflight failed/)
    assert.equal(stopped, started)
    assert.equal(calls.length, 0)
    item._onStart = onStart
    assert.equal(await item.start(), true)
    assert.equal(item.run, true)
  })
}
