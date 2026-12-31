import { ElMessage } from 'element-plus'
import { I18nT } from '@lang/index'
import IPC from '@/util/IPC'
import { reactiveBind } from '@/util/Index'
import { LspController } from './Operation'

export default reactiveBind(
  new LspController({
    send: (method, argument) =>
      IPC.sendSensitive('app-fork:lsp', method, ...(argument ? [argument] : [])),
    off: (key) => IPC.off(key),
    notice(type, name, detail) {
      ElMessage({
        type,
        message: detail ? `${name}: ${detail}` : I18nT('lsp.completed', { name }),
        showClose: true
      })
    }
  })
)
