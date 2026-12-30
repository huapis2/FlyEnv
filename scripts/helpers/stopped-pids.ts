import assert from 'node:assert/strict'

export function stoppedPids(result: unknown): (string | number)[] {
  assert.ok(result && typeof result === 'object' && 'APP-Service-Stop-PID' in result)
  const pids = result['APP-Service-Stop-PID']
  assert.ok(Array.isArray(pids))
  assert.ok(pids.every((pid) => typeof pid === 'string' || typeof pid === 'number'))
  return pids
}
