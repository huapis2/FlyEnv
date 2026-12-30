import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'

// The dev runner owns exactly one directly spawned Electron. Never look up
// other applications by name or send a second signal to a potentially reused PID.
export async function ElectronKill(
  child: ChildProcess | null,
  signal: 'SIGINT' | 'SIGTERM' = 'SIGINT'
) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (!child.killed && !child.kill(signal)) {
    throw new Error('Could not stop the current FlyEnv development process')
  }
  // A successful kill() only means the signal was sent, not that the app exited.
  await once(child, 'exit')
}
