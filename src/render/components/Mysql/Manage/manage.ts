import { reactive } from 'vue'
import localForage from 'localforage'
import { MessageError, MessageSuccess, MessageWarning } from '@/util/Element'
import { I18nT } from '@lang/index'
import type { ModuleInstalledItem } from '@/core/Module/ModuleInstalledItem'
import IPC from '@/util/IPC'
import { forkTerminalRequest } from '@/util/ForkTerminalRequest'
import { BrewStore } from '@/store/brew'
import { waitTime } from '@/util/Index'
import { dialog, shell } from '@/util/NodeFn'

export type MySQLDatabaseItem = {
  name: string
  users: string[]
}

export type MySQLDatabaseSavedItem = {
  database: string
  user: string
  mark: string
}

export type MySQLUserItem = Record<string, string>

type MySQLManageType = {
  inited: boolean
  userPassword: Record<string, MySQLUserItem>
  backupDir: Record<string, string>
  updating: Record<string, boolean>
  backuping: Record<string, boolean>
  databaseRaw: Record<string, MySQLDatabaseItem[]>
  databaseSaved: Record<string, MySQLDatabaseSavedItem[]>
  init: (flag: 'mysql' | 'mariadb') => void
  save: () => void
  passwordChange: (item: ModuleInstalledItem, user: string, password: string) => Promise<boolean>
  releaseDatabase: (bin: string) => void
  fetchDatabase: (item: ModuleInstalledItem) => Promise<MySQLDatabaseItem[]>
  addDatabase: (item: ModuleInstalledItem, data: any) => Promise<boolean>
  backupDatabase: (item: ModuleInstalledItem, databases: string[]) => Promise<boolean>
}

const MySQLManageKey = 'flyenv-mysql-manage-key'

const queries = new Map<string, symbol>()

// Database snapshots contain credentials. Preserve progress listeners until the
// terminal response and never re-send an operation with an unknown outcome.
async function databaseRequest(item: ModuleInstalledItem, method: string, ...args: unknown[]) {
  const res = await forkTerminalRequest(
    `app-fork:${item.typeFlag}`,
    [method, JSON.parse(JSON.stringify(item)), ...args],
    I18nT('mysql.requestTimeout'),
    method === 'backupDatabase' ? 60 * 60 * 1000 : 360_000,
    undefined,
    true
  )
  if (res.code !== 0) throw new Error(res.msg || I18nT('base.fail'))
  return res.data
}

function notify(show: (message: string) => void, message: string) {
  try {
    show(message)
  } catch {
    // A page/notification disappearing cannot change the database result.
  }
}

function reportFailure(error: unknown) {
  notify(MessageError, error instanceof Error ? error.message : String(error))
}

const MySQLManage = reactive<MySQLManageType>({
  userPassword: {},
  backupDir: {},
  updating: {},
  backuping: {},
  databaseRaw: {},
  databaseSaved: {},
  inited: false,
  init(flag: 'mysql' | 'mariadb') {
    const initInstalledRootPassword = () => {
      const brewStore = BrewStore()
      const items = brewStore.module(flag).installed
      for (const item of items) {
        item.rootPassword = this.userPassword?.[item.bin]?.root ?? 'root'
      }
    }
    if (this.inited) {
      initInstalledRootPassword()
      return
    }
    this.inited = true
    localForage
      .getItem(MySQLManageKey)
      .then((res: any) => {
        if (res) {
          this.userPassword = reactive(res?.userPassword ?? {})
          this.backupDir = reactive(res?.backupDir ?? {})
          this.databaseSaved = reactive(res?.databaseSaved ?? [])
          initInstalledRootPassword()
        }
      })
      .catch()
  },
  save() {
    const data = JSON.parse(JSON.stringify(this))
    delete data.databaseRaw
    delete data.updating
    delete data.backuping
    delete data.inited
    localForage.setItem(MySQLManageKey, data).catch(reportFailure)
  },
  async backupDatabase(item, databases) {
    const { bin } = item
    if (this.backuping[bin] || this.updating[bin] || !databases.length) return false
    const selection = [...databases]
    this.backuping[bin] = true
    try {
      let saveDir = this.backupDir[bin]
      if (!saveDir) {
        const { canceled, filePaths } = await dialog.showOpenDialog({
          properties: ['openDirectory', 'createDirectory', 'showHiddenFiles']
        })
        if (canceled || !filePaths.length) return false
        saveDir = filePaths[0]
      }
      if (!item.run) {
        const started = await item.start()
        if (started !== true) throw new Error(started || I18nT('base.fail'))
        await waitTime(1000)
      }
      const errors = await databaseRequest(item, 'backupDatabase', selection, saveDir)
      if (!Array.isArray(errors)) throw new Error(I18nT('base.fail'))
      if (errors.length === 0) notify(MessageSuccess, I18nT('base.success'))
      else
        notify(errors.length < selection.length ? MessageWarning : MessageError, errors.join('\n'))
      if (errors.length < selection.length) {
        void Promise.resolve()
          .then(() => shell.openPath(saveDir))
          .catch(reportFailure)
      }
      return errors.length === 0
    } catch (error) {
      reportFailure(error)
      return false
    } finally {
      delete this.backuping[bin]
    }
  },
  async passwordChange(item, user, password) {
    const { bin } = item
    if (this.updating[bin] || this.backuping[bin]) return false
    if (!password || /['"，。？！；：“”‘’（）【】《》￥&\u4e00-\u9fa5]+/.test(password)) {
      MessageError(I18nT(password ? 'mysql.passwordFormatError' : 'mysql.passwordNoEmpty'))
      return false
    }
    this.updating[bin] = true
    try {
      const stopped = await item.stop()
      if (stopped !== true) throw new Error(stopped || I18nT('base.fail'))
      await waitTime(1500)
      const updated = await databaseRequest(item, 'passwordChange', user, password)
      if (updated !== true) throw new Error(I18nT('base.fail'))
      if (user === 'root') item.rootPassword = password
      this.userPassword[bin] ??= {}
      this.userPassword[bin][user] = password
      try {
        this.save()
      } catch (error) {
        reportFailure(error)
      }
      notify(MessageSuccess, I18nT('base.success'))
      // Starting the normal instance is a separate operation, not another password write.
      try {
        const started = await item.start()
        if (started !== true) MessageError(started || I18nT('base.fail'))
      } catch (error) {
        reportFailure(error)
      }
      return true
    } catch (error) {
      reportFailure(error)
      return false
    } finally {
      delete this.updating[bin]
    }
  },
  releaseDatabase(bin) {
    queries.delete(bin)
    delete this.databaseRaw[bin]
  },
  async fetchDatabase(item) {
    const { bin } = item
    const query = Symbol()
    queries.set(bin, query)
    try {
      const data = await databaseRequest(item, 'getDatabasesWithUsers')
      if (queries.get(bin) !== query) return []
      if (!Array.isArray(data?.list)) throw new Error(I18nT('base.fail'))
      const list: MySQLDatabaseItem[] = data.list
      this.databaseRaw[bin] = list
      const users = new Set((data.allUsers ?? []).map((u: { User: string }) => u.User))
      const passwords = this.userPassword[bin]
      let changed = false
      if (passwords && users.size) {
        for (const user of Object.keys(passwords)) {
          if (!users.has(user)) {
            delete passwords[user]
            changed = true
          }
        }
      }
      const saved = this.databaseSaved[bin]
      if (saved && users.size) {
        this.databaseSaved[bin] = saved.filter((d) => list.some((row) => row.name === d.database))
        if (this.databaseSaved[bin].length !== saved.length) changed = true
      }
      if (changed) this.save()
      return list
    } catch (error) {
      if (queries.get(bin) === query) reportFailure(error)
      return []
    } finally {
      if (queries.get(bin) === query) queries.delete(bin)
    }
  },
  addDatabase(item: ModuleInstalledItem, data: any) {
    return new Promise(async (resolve, reject) => {
      if (!item.run) {
        const res = await item.start()
        if (typeof res === 'string') {
          MessageError(res)
          return reject(new Error(res))
        }
      }
      await waitTime(1000)
      IPC.send(
        `app-fork:${item.typeFlag}`,
        'addDatabase',
        JSON.parse(JSON.stringify(item)),
        JSON.parse(JSON.stringify(data))
      ).then((key: string, res: any) => {
        IPC.off(key)
        if (res?.code === 0) {
          let saved = this.databaseSaved?.[item.bin]
          if (!saved) {
            this.databaseSaved[item.bin] = reactive([])
            saved = this.databaseSaved[item.bin]
          }
          saved.unshift(
            reactive({
              database: data.database,
              user: data.user,
              mark: ''
            })
          )

          let userPassword = this.userPassword?.[item.bin]
          if (!userPassword) {
            this.userPassword[item.bin] = reactive({})
            userPassword = this.userPassword[item.bin]
          }
          userPassword[data.user] = data.password

          this.save()
          this.fetchDatabase(item).catch()
          MessageSuccess(I18nT('base.success'))
          resolve(true)
          return
        }
        MessageError(res?.msg ?? I18nT('base.fail'))
        reject(new Error(I18nT('base.fail')))
      })
    })
  }
})

MySQLManage.init = MySQLManage.init.bind(MySQLManage)
MySQLManage.save = MySQLManage.save.bind(MySQLManage)
MySQLManage.passwordChange = MySQLManage.passwordChange.bind(MySQLManage)
MySQLManage.fetchDatabase = MySQLManage.fetchDatabase.bind(MySQLManage)
MySQLManage.addDatabase = MySQLManage.addDatabase.bind(MySQLManage)
MySQLManage.backupDatabase = MySQLManage.backupDatabase.bind(MySQLManage)

export { MySQLManage }
