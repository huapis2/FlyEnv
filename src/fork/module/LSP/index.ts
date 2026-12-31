import EnvSync from '@shared/EnvSync'
import { ForkPromise } from '@shared/ForkPromise'
import { LspManager } from './Manager'
import { createInstaller } from './Installer'
import type { ChangeResult, LspItem } from './Catalog'

export default {
  exec(method: string, ...args: unknown[]) {
    return new ForkPromise<LspItem[] | ChangeResult>(async (resolve, _reject, progress) => {
      const [argument] = args
      const list =
        method === 'list' && (args.length === 0 || (args.length === 1 && argument === 'reloadPath'))
      const change =
        (method === 'install' || method === 'update' || method === 'uninstall') &&
        args.length === 1 &&
        typeof argument === 'string'
      if (!list && !change) throw new Error('Invalid LSP request')
      // The refresh button must pick up newly configured PATH directories before the cache expires.
      if (list && argument === 'reloadPath') await EnvSync.clean()
      const env = await EnvSync.sync().catch(() => process.env)
      const installer = createInstaller(env)
      const manager = new LspManager(
        global.Server.BaseDir!,
        installer.install,
        installer.requirements
      )
      if (change) resolve(await manager.change(method, argument, progress))
      else resolve(await manager.list())
    })
  }
}
