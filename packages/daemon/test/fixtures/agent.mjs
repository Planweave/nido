#!/usr/bin/env node
// Stands in for `codex exec --json`. The prompt selects the behavior, the event lines copy the real format.
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const prompt = readFileSync(0, 'utf8')
const say = (event) => console.log(JSON.stringify(event))
const args = process.argv.slice(2)
writeFileSync('call.json', JSON.stringify({ args, cwd: process.cwd(), env: Object.keys(process.env).sort(), tmp: process.env.TMPDIR }))
const resumed = args.indexOf('resume')
say({ type: 'thread.started', thread_id: resumed < 0 ? 'session-1' : args.at(-2) })
say({ type: 'turn.started' })

if (prompt === 'edit') {
  const command = { id: 'i1', type: 'command_execution', command: 'npm test' }
  say({ type: 'item.started', item: { ...command, status: 'in_progress', exit_code: null } })
  writeFileSync('app.txt', 'changed\n')
  say({ type: 'item.completed', item: { ...command, status: 'completed', exit_code: 1 } })
  say({ type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: process.cwd() + '/app.txt', kind: 'update' }] } })
  say({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Changed app.txt' } })
  say({ type: 'turn.completed', usage: { input_tokens: 90, cached_input_tokens: 40, output_tokens: 10 } })
} else if (prompt === 'hang' || prompt === 'leave') {
  // Agents run commands of their own, which can ignore a polite stop.
  const child = spawn('sh', ['-c', 'trap "" TERM INT HUP; while :; do sleep 1; done'], { stdio: 'ignore' })
  appendFileSync('pids', process.pid + '\n' + child.pid + '\n')
  say({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'Working' } })
  if (prompt === 'leave') {
    say({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
    process.exit()
  }
} else if (prompt === 'limit') {
  say({ type: 'turn.failed', error: { message: "You've hit your usage limit." } })
  process.exit(1)
} else if (prompt === 'silent') {
  // Exits cleanly without ever completing its turn.
} else if (prompt === 'crash') {
  say({ type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 5 } })
  console.error('boom')
  process.exit(3)
}
