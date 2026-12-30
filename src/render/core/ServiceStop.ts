type Operation = Promise<boolean | string>

// A stop queued behind start is not a running stop: start (and its own
// version-switch preflight) must never await a request that is waiting on it.
const stopping = new WeakMap<object, Operation>()
const queued = new WeakMap<Operation, Operation>()

export const currentServiceStop = (item: object) => stopping.get(item)

export function requestServiceStop(
  item: object,
  starting: Operation | undefined,
  stop: () => Operation
): Operation {
  if (starting) {
    const existing = queued.get(starting)
    if (existing) return existing
    const pending = starting.then((result) =>
      result === true ? requestServiceStop(item, undefined, stop) : result
    )
    queued.set(starting, pending)
    return pending
  }
  const existing = stopping.get(item)
  if (existing) return existing
  const pending = stop().finally(() => stopping.delete(item))
  stopping.set(item, pending)
  return pending
}
