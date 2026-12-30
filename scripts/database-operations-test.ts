import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import * as vue from 'vue'
import { createPinia } from 'pinia'
import { loadIsolated } from './helpers/load-isolated'
import { dumpDatabases } from '../src/fork/module/Mysql/DatabaseDump'
import { ForkPromise } from '../src/shared/ForkPromise'
import * as accountSession from '../src/fork/module/Mysql/AccountSession'
import { compareVersions } from '../src/shared/compare-versions'

test('concurrent same-name exports never replace a previous dump; failed siblings stay isolated', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flyenv dumps '))
  try {
    const fixture = join(dir, 'export.cjs')
    await writeFile(
      fixture,
      `
      const fs = require('node:fs')
      const file = process.argv.find(a => a.startsWith('--result-file=')).slice(14)
      fs.writeFileSync(file, process.argv[2] + process.argv.at(-1))
      if (process.argv.at(-1) === 'broken') process.exit(7)
    `
    )
    const dump = (source: string, names: string[]) =>
      dumpDatabases(process.execPath, [fixture, source], '', names, dir)
    const [a, b] = await Promise.all([dump('a', ['db', 'broken', 'db']), dump('b', ['db'])])
    assert.equal(a.length, 1)
    assert.equal(b.length, 0)
    const files = (await readdir(dir)).filter((file) => file.endsWith('.sql'))
    assert.deepEqual(
      (await Promise.all(files.map((file) => readFile(join(dir, file), 'utf8')))).sort(),
      ['adb', 'adb', 'bdb']
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function loadDatabaseService(db: 'Mysql' | 'Mariadb', mocks: Record<string, unknown>) {
  const { default: service } = await loadIsolated(
    `src/fork/module/${db}/index.ts`,
    {
      '../Base': { Base: class {} },
      '@shared/ServiceStopContext': {},
      '@lang/runtime': { I18nT: (key: string) => key },
      '../../Fn': {
        readFile: async () => '',
        waitTime: async () => {},
        execPromise: async () => {
          throw new Error('private SQL details')
        }
      },
      '../../util/ServiceStart': {},
      '@shared/ForkPromise': { ForkPromise },
      '../../TaskQueue': {},
      '@shared/utils': { isWindows: () => false },
      '@shared/Process': {},
      '@shared/StopProcessList': {},
      '@shared/ProcessSnapshot': {},
      ini: { parse: () => ({}) },
      '@shared/compare-versions': { compareVersions },
      '@shared/EnvSync': {},
      './AccountSession': accountSession,
      './MacPortsResources': {},
      './DatabaseDump': {},
      '../Mysql/AccountSession': accountSession,
      '../Mysql/MacPortsResources': {},
      '../Mysql/DatabaseDump': {},
      'node:module': { createRequire: () => () => ({}) },
      fs: { existsSync: () => false },
      ...mocks
    },
    { global: { Server: { MysqlDir: '/fixture', MariaDBDir: '/fixture' } } }
  )
  return service
}

test('MariaDB: first start rejects with the original error after cleaning up new files', async () => {
  const failure = new Error('database startup failed')
  const created = new Set<string>()
  const removed: string[] = []
  const service = await loadDatabaseService('Mariadb', {
    fs: { existsSync: (path: string) => created.has(path) },
    '@shared/utils': { isWindows: () => false, pathFixedToUnix: (path: string) => path },
    'mysql2/promise': {},
    '../../Fn': {
      AppLog: () => '',
      waitTime: async () => {},
      readFile: async () => '',
      mkdirp: async (path: string) => created.add(path),
      writeFile: async (path: string) => created.add(path),
      remove: async (path: string) => removed.push(path),
      chmod: async () => {},
      execPromise: async () => ({ stdout: '' })
    },
    '../../util/ServiceStart': {
      serviceStartSpawn: async () => {
        throw failure
      }
    }
  })
  const item = { version: '11.6.1', bin: '/fixture/bin/mariadbd', path: '/fixture' }
  await assert.rejects(Promise.resolve(service._startServer(item)), (error) => error === failure)
  assert.deepEqual(removed, [join('/fixture', 'data-11.6'), join('/fixture', 'my-11.6.cnf')])
})

for (const windows of [false, true]) {
  test(`MySQL groups: ${windows ? 'Windows' : 'Unix'} startup keeps the PID and group identity`, async () => {
    const calls: string[] = []
    const start = async (platform: string) => {
      calls.push(platform)
      return { 'APP-Service-Start-PID': '123' }
    }
    const service = await loadDatabaseService('Mysql', {
      fs: { existsSync: () => true, readdirSync: () => ['existing'] },
      '@shared/utils': { isWindows: () => windows },
      'mysql2/promise': {},
      '../../Fn': { mkdirp: async () => {}, serviceStartExecCMD: () => start('windows') },
      '../../util/ServiceStart': { serviceStartSpawn: () => start('unix') }
    })
    service.stopGroupService = async () => ({ 'APP-Service-Stop-PID': ['100'] })
    const version = { bin: '/fixture/bin/mysqld', version: '8.4.1' }
    const group = { id: 'a', version, port: 3307, dataDir: '/fixture/data' }
    const result = await service.startService(version, { group })
    assert.deepEqual(calls, [windows ? 'windows' : 'unix'])
    assert.equal(result['APP-Service-Start-PID'], '123')
    assert.deepEqual(result['APP-Service-Stop-PID'], ['100'])
    assert.equal(result['APP-Service-Start-Item'].bin, join('/fixture', 'group/my-group-a.cnf'))
    assert.equal(result['APP-Service-Stop-Args'][0].bin, version.bin)
    assert.equal(result['APP-Service-Stop-Args'][1].group.id, 'a')
  })
}

test('MySQL groups: status sync rejects sentinel PIDs without skipping other groups', async () => {
  const terminal = await loadIsolated('src/render/util/ForkTerminalRequest.ts', {
    '@/util/IPC': {}
  })
  const { MysqlStore } = await loadIsolated(
    'src/render/components/Mysql/mysql.ts',
    {
      '@/util/path-browserify': { join },
      '@/util/NodeFn': {},
      '@/util/ForkTerminalRequest': terminal,
      '@/util/mcpServiceStatus': {},
      '@lang/index': {}
    },
    { window: { Server: { MysqlDir: '/fixture' } } }
  )
  const store = MysqlStore(createPinia())
  store.all = [
    { id: 'a', version: { running: true } },
    { id: 'b', version: {} }
  ]
  store.syncServiceStatus([
    { bin: join('/fixture', 'group/my-group-a.cnf'), pid: '-1' },
    { bin: join('/fixture', 'group/my-group-b.cnf'), pid: '123' }
  ])
  assert.equal(store.all[0].version.running, false)
  assert.equal(store.all[1].version.running, true)
})

async function databaseModule(
  db: 'Mysql' | 'Mariadb',
  failed: string[],
  hosts = ['localhost', '127.0.0.1']
) {
  let stopped = 0
  const attempts: string[] = []
  const connection = {
    async query(sql: string, values: string[]) {
      if (/^SELECT Host/i.test(sql.trim())) return [hosts.map((Host) => ({ Host }))]
      if (/^(ALTER USER|UPDATE mysql.user)/i.test(sql.trim())) {
        const host = values[1]
        attempts.push(host)
        if (failed.includes(host)) throw new Error('private SQL details')
      }
      return [{ affectedRows: 1 }]
    },
    async end() {}
  }
  const service = await loadDatabaseService(db, {
    'mysql2/promise': { createConnection: async () => connection }
  })
  service._startServer = async () => ({ 'APP-Service-Start-PID': 12345 })
  service._stopServer = async () => {
    stopped++
  }
  const item = {
    version: db === 'Mysql' ? '8.4.1' : '11.6.1',
    bin: '/fixture/unused',
    rootPassword: ''
  }
  return {
    item,
    attempts,
    stopped: () => stopped,
    reset: async () => service.passwordChange(item, 'fixture', randomUUID())
  }
}
for (const db of ['Mysql', 'Mariadb'] as const) {
  test(`${db}: failed writes propagate, redact SQL and stop the maintenance instance`, async () => {
    const app = await databaseModule(db, ['localhost', '127.0.0.1'])
    await assert.rejects(app.reset(), (error) => !String(error).includes('private SQL details'))
    assert.equal(app.stopped(), 1)
    assert.equal(app.item.rootPassword, '')
  })
  test(`${db}: attempt both existing accounts even on partial failure`, async () => {
    const app = await databaseModule(db, ['localhost'])
    await assert.rejects(app.reset(), /localhost/)
    assert.deepEqual(app.attempts, ['localhost', '127.0.0.1'])
    assert.equal(app.stopped(), 1)
    assert.equal(app.item.rootPassword, '')
  })
  test(`${db}: a single existing account is sufficient, no account is not`, async () => {
    const app = await databaseModule(db, [], ['localhost'])
    assert.equal(await app.reset(), true)
    assert.deepEqual(app.attempts, ['localhost'])
    const missing = await databaseModule(db, [], [])
    await assert.rejects(missing.reset())
    assert.equal(missing.stopped(), 1)
  })
}

async function controller(failNotice = false) {
  const replies: Array<(data: any) => void> = []
  const active = new Set<string>()
  const messages: string[] = []
  const selections: string[][] = []
  const send = (_channel: string, method: string, _item: unknown, selection: string[]) => ({
    key: String(replies.length),
    then(fn: (key: string, data: any) => void) {
      const key = String(replies.length)
      if (method === 'backupDatabase') selections.push([...selection])
      active.add(key)
      replies.push((data) => {
        if (active.has(key)) fn(key, data)
      })
    }
  })
  const ipc = { sendSensitive: send, off: (key: string) => active.delete(key) }
  const terminal = await loadIsolated('src/render/util/ForkTerminalRequest.ts', {
    '@/util/IPC': ipc
  })
  const { MySQLManage: manager } = await loadIsolated(
    'src/render/components/Mysql/Manage/manage.ts',
    {
      vue,
      localforage: { setItem: async () => {} },
      '@/util/Element': {
        MessageSuccess: () => {
          if (failNotice) throw new Error('notification unavailable')
          messages.push('success')
        },
        MessageError: () => messages.push('error'),
        MessageWarning: () => messages.push('warning')
      },
      '@lang/index': { I18nT: (k: string) => k },
      '@/util/IPC': ipc,
      '@/util/ForkTerminalRequest': terminal,
      '@/store/brew': {},
      '@/util/Index': { waitTime: async () => {} },
      '@/util/NodeFn': {
        shell: { openPath: async () => true },
        dialog: { showOpenDialog: async () => ({ canceled: true }) }
      }
    }
  )
  const item = {
    typeFlag: 'mysql',
    bin: 'instance-a',
    run: true,
    stop: async (): Promise<string | boolean> => true,
    start: async () => true
  }
  return { manager, item, active, messages, replies, selections }
}

test('failed pre-stop prevents reset; progress retains the lock and only success changes the saved value', async () => {
  const { item, manager, active, replies } = await controller()
  const value = randomUUID()
  const failed = manager.passwordChange({ ...item, stop: async () => 'stop failed' }, 'root', value)
  await tick()
  assert.equal(replies.length, 0)
  assert.equal(await failed, false)
  const pending = manager.passwordChange(item, 'root', value)
  await tick()
  replies[0]({ code: 200 })
  assert.equal(active.size, 1)
  assert.equal(await manager.passwordChange(item, 'root', value), false)
  replies[0]({ code: 1 })
  assert.equal(await pending, false)
  assert.equal(active.size, 0)
  assert.equal(manager.userPassword[item.bin], undefined)
  const retry = manager.passwordChange(item, 'root', value)
  await tick()
  replies[1]({ code: 0, data: true })
  assert.equal(await retry, true)
  assert.ok(manager.userPassword[item.bin].root === value)
  assert.equal(active.size, 0)
})

test('backup settles on success, partial failure, cancellation and retry, not on progress', async () => {
  const { manager, item, replies, active, messages } = await controller()
  manager.backupDir[item.bin] = '/fixture'
  let done = false
  const first = manager.backupDatabase(item, ['example']).then((value: boolean) => {
    done = true
    return value
  })
  await tick()
  replies[0]({ code: 0, data: [] })
  await tick()
  assert.equal(done, true)
  assert.equal(await first, true)
  const next = manager.backupDatabase(item, ['example', 'other'])
  await tick()
  replies[1]({ code: 200 })
  assert.equal(active.size, 1)
  assert.equal(await manager.backupDatabase(item, ['example']), false)
  replies[1]({ code: 0, data: ['one failed'] })
  assert.equal(await next, false)
  assert.deepEqual(messages, ['success', 'warning'])
  assert.equal(active.size, 0)
  delete manager.backupDir[item.bin]
  assert.equal(await manager.backupDatabase(item, ['example']), false)
  assert.ok(!manager.backuping[item.bin])
})

test('database lists are per instance and only the newest response may edit a list', async () => {
  const { manager, item, replies, active } = await controller()
  const other = { ...item, bin: 'instance-b', typeFlag: 'mariadb' }
  const data = (name: string) => ({ code: 0, data: { list: [{ name, users: [] }], allUsers: [] } })
  const requests = [
    manager.fetchDatabase(item),
    manager.fetchDatabase(other),
    manager.fetchDatabase(item)
  ]
  await tick()
  replies[2](data('new'))
  replies[1](data('other'))
  replies[0](data('old'))
  await Promise.all(requests)
  assert.equal(manager.databaseRaw[item.bin]?.[0].name, 'new')
  assert.equal(manager.databaseRaw[other.bin]?.[0].name, 'other')
  assert.equal(active.size, 0)
})

test('closing an instance retires pending queries without discarding a different drawer', async () => {
  const { manager, item, replies, active } = await controller()
  const calls = [manager.fetchDatabase(item), manager.fetchDatabase({ ...item, bin: 'other' })]
  manager.releaseDatabase(item.bin)
  for (const reply of replies)
    reply({ code: 0, data: { list: [{ name: 'db', users: [] }], allUsers: [] } })
  await Promise.all(calls)
  assert.equal(manager.databaseRaw[item.bin], undefined)
  assert.equal(manager.databaseRaw.other[0].name, 'db')
  assert.equal(active.size, 0)
})

test('backup snapshots the selection and recovers from an interrupted request', async () => {
  const { manager, item, active, replies, messages, selections } = await controller()
  manager.backupDir[item.bin] = '/fixture'
  item.run = false
  const selection = ['db1', 'db2']
  const task = manager.backupDatabase(item, selection)
  selection.splice(0)
  await tick()
  assert.deepEqual(selections, [['db1', 'db2']])
  replies[0]({ code: 1, msg: 'unavailable' })
  assert.equal(await task, false)
  assert.equal(active.size, 0)
  assert.ok(!manager.backuping[item.bin])
  const retry = manager.backupDatabase(item, ['db1'])
  await tick()
  replies[1]({ code: 0, data: [] })
  assert.equal(await retry, true)
  assert.deepEqual(messages, ['error', 'success'])
})

test('a failed success notification cannot negate a completed backup', async () => {
  const { manager, item, active, replies } = await controller(true)
  manager.backupDir[item.bin] = '/fixture'
  const task = manager.backupDatabase(item, ['db'])
  await tick()
  replies[0]({ code: 0, data: [] })
  assert.equal(await task, true)
  assert.equal(active.size, 0)
  assert.equal(replies.length, 1)
})
