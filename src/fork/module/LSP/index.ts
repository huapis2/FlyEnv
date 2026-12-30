import EnvSync from '@shared/EnvSync'
import { ForkPromise } from '@shared/ForkPromise'
import { LspManager } from './Manager'
import { createInstaller } from './Installer'
import type { ChangeResult, LspItem } from './Catalog'

export default {
  exec(method: string, ...args: unknown[]) {
    return new ForkPromise<LspItem[] | ChangeResult>(async (resolve, _reject, progress) => {
      const [id] = args
      const list = method === 'list' && args.length === 0
      if (
        !list &&
        ((method !== 'install' && method !== 'update' && method !== 'uninstall') ||
          args.length !== 1 ||
          typeof id !== 'string')
      )
        throw new Error('Invalid LSP request')
      const env = await EnvSync.sync().catch(() => process.env)
      const installer = createInstaller(env)
      const manager = new LspManager(
        global.Server.BaseDir!,
        installer.install,
        installer.requirements
      )
      if (method === 'install' || method === 'update' || method === 'uninstall') {
        resolve(await manager.change(method, id as string, progress))
      } else resolve(await manager.list())
    })
  }
}
