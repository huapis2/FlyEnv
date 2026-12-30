import { ElMessage } from 'element-plus'
import { I18nT } from '@lang/index'
import IPC from '@/util/IPC'
import { reactiveBind } from '@/util/Index'
import { LspController } from './Operation'

export default reactiveBind(
  new LspController({
    send: (method, id) => IPC.sendSensitive('app-fork:lsp', method, ...(id ? [id] : [])),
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
