import type { Action, ChangeResult, LspItem } from '@fork/module/LSP/Catalog'

export type Response = { code: number; data?: unknown; msg?: string; outcome?: string }
type Dependencies = {
  send: (
    method: string,
    argument?: string
  ) => {
    key: string
    then: (callback: (key: string, response: Response) => void) => void
  }
  off: (key: string) => void
  notice: (kind: 'success' | 'warning' | 'error', name: string, detail?: string) => void
}

type Operation = {
  active: boolean
  action: Action
  stages: string[]
  percent?: number
  error?: string
  unknown?: boolean
}
class UnknownResult extends Error {}
const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 600)

export class LspController {
  items: LspItem[] = []
  operations: Record<string, Operation> = {}
  loading = false
  error = ''
  private scan = 0
  constructor(private readonly deps: Dependencies) {}

  private request<T>(
    method: string,
    argument?: string,
    progress?: (stage: string) => void
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const request = this.deps.send(method, argument)
      let done = false
      const finish = () => {
        done = true
        clearTimeout(timer)
        this.deps.off(request.key)
      }
      const timer = setTimeout(
        () => {
          finish()
          reject(new UnknownResult('IPC timeout'))
        },
        method === 'list' ? 30000 : 20 * 60 * 1000
      )
      try {
        request.then((_key, response) => {
          if (done) return
          if (response?.code === 200) {
            if (response.msg) progress?.(response.msg)
            return
          }
          finish()
          if (response?.code === 0 && response.data) resolve(response.data as T)
          else if (
            response?.outcome === 'unknown' ||
            response?.code !== 1 ||
            /Fork process exited|result is unknown/i.test(response?.msg ?? '')
          )
            reject(new UnknownResult(response?.msg))
          else reject(new Error(response.msg || 'LSP request failed'))
        })
      } catch (error) {
        finish()
        reject(error)
      }
    })
  }

  async refresh({ reloadPath = false } = {}) {
    if (reloadPath && this.loading) return
    const token = ++this.scan
    this.loading = true
    try {
      const items = await this.request<LspItem[]>('list', reloadPath ? 'reloadPath' : undefined)
      if (token !== this.scan) return
      // A scan may run while another worker is replacing its installation.
      this.items = items.map((row) =>
        this.operations[row.id]?.active
          ? (this.items.find((item) => item.id === row.id) ?? row)
          : row
      )
      this.error = ''
    } catch (error) {
      if (token === this.scan) this.error = reason(error)
    } finally {
      if (token === this.scan) this.loading = false
    }
  }

  private notify(kind: 'success' | 'warning' | 'error', name: string, detail?: string) {
    try {
      this.deps.notice(kind, name, detail)
    } catch {
      /* Notifications are supplementary. */
    }
  }

  async change(action: Action, row: LspItem) {
    const { id, name } = row
    if (row.source === 'sdk' || this.operations[id]?.active || row.status === 'unknown') return
    if (action === 'install' ? row.status !== 'missing' : !row.version) return
    if (action !== 'uninstall' && (row.unsupported || row.missing.length)) return
    this.operations[id] = { active: true, action, stages: [] }
    const state = this.operations[id]
    try {
      const result = await this.request<ChangeResult>(action, id, (message) => {
        const [stage, value] = message.split(':')
        if (
          !/^(download|resolve|checksum|extract|verify|publish|remove|go|npm|gem|dotnet)$/.test(
            stage
          )
        )
          return
        if (state.stages.at(-1) !== stage) state.stages = [...state.stages.slice(-11), stage]
        state.percent = value ? Number(value) : undefined
      })
      if (result.item?.id !== id) throw new UnknownResult('Invalid LSP result')
      this.items = this.items.map((item) => (item.id === id ? result.item : item))
      this.notify('success', name)
      for (const warning of result.warnings) this.notify('warning', name, warning)
    } catch (error) {
      // IPC can stringify an Error whose message already names the server.
      const detail = reason(error).replace(/^Error: /, '')
      const prefix = `${name}: `
      state.error = detail.startsWith(prefix) ? detail.slice(prefix.length) : detail
      state.unknown = error instanceof UnknownResult
      this.notify('error', name, state.error)
    } finally {
      state.active = false
    }
    await this.refresh()
  }
}
