import { ElMessage } from 'element-plus'
import { AsyncComponentShow } from '@/util/AsyncComponent'

let active = false

const release = () => {
  active = false
}

const reportError = (error: unknown) => {
  release()
  ElMessage.error(error instanceof Error ? error.message : String(error))
}

export async function showLog() {
  if (active) return
  active = true
  try {
    const { default: panel } = await import('./log.vue')
    // This drawer closes without submitting, so the promise cannot signal its dismissal.
    void AsyncComponentShow(panel, { onVnodeUnmounted: release }).catch(reportError)
  } catch (error) {
    reportError(error)
  }
}
