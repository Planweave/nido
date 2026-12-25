import { spawnSync } from 'node:child_process'

function descendants(root: number) {
  const ps = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
  const rows = (ps.stdout ?? '').trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
  const found = new Set([root])
  let size = 0
  while (size !== found.size) {
    size = found.size
    for (const [pid, parent] of rows) if (pid !== ps.pid && found.has(parent!)) found.add(pid!)
  }
  found.delete(root)
  return found
}

function signal(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(pid, name)
  } catch {
    // It has already exited.
  }
}

/**
 * End everything a process started. Pause the tree until no new process appears, so none
 * can be started between listing and killing.
 */
function killDescendants(root: number, paused = new Set<number>()) {
  for (;;) {
    const fresh = [...descendants(root)].filter((pid) => !paused.has(pid))
    if (!fresh.length) break
    for (const pid of fresh) {
      signal(pid, 'SIGSTOP')
      paused.add(pid)
    }
  }
  for (const pid of paused) signal(pid, 'SIGKILL')
}

/** A model turn has child processes of its own, which would otherwise be orphaned and keep using quota. */
export function killChildren() {
  killDescendants(process.pid)
}

export function killTree(pid: number) {
  signal(pid, 'SIGSTOP')
  killDescendants(pid, new Set([pid]))
}
