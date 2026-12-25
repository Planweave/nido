import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { killTree } from './children.js'

export type AgentEvent =
  | { type: 'started'; session: string }
  | { type: 'message'; text: string }
  | { type: 'command'; command: string; exitCode?: number }
  | { type: 'files'; paths: string[] }

export type AgentResult = {
  /** `finished` means the agent ended its turn. Whether the work is right needs separate evidence. */
  outcome: 'finished' | 'stopped' | 'failed'
  session: string | null
  message: string | null
  usage: Record<string, number> | null
  error?: 'AGENT_MISSING' | 'AGENT_FAILED' | 'INCOMPLETE' | 'RATE_LIMIT' | 'TIMEOUT'
}

export type AgentTask = {
  cwd: string
  prompt: string
  /** Continue an earlier session instead of starting a new one. */
  session?: string
  /** Paths in the home folder the agent may read, besides the copy. */
  readable?: string[]
  timeoutMs?: number
  onEvent?: (event: AgentEvent) => void
}

export type AgentRun = { stop(): void; result: Promise<AgentResult> }
export type Agent = { start(task: AgentTask): AgentRun }

const toolchain = dirname(dirname(realpathSync(process.execPath)))

/**
 * Hides everything in a folder except the given paths. The folders leading to them stay
 * listable, because tools such as Node look up every parent of the files they load.
 */
export function hidden(folder: string, visible: string[]): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    if (visible.includes(path)) return []
    return visible.some((v) => v.startsWith(path + sep)) ? hidden(path, visible) : [path]
  })
}

/**
 * What the agent's commands may touch. The home folder holds keys and other projects, so it is
 * hidden except for the copy and the listed paths. Only the copy and a private temp folder are
 * writable, and commands have no network.
 *
 * `exec resume` has no sandbox option, so every run takes its limits as config. A resumed run
 * must never have more access than the first one.
 */
function limits(cwd: string, readable: string[]) {
  const visible = [toolchain, ...readable]
  const access = [
    [':root', 'read'],
    ...hidden(realpathSync(homedir()), [realpathSync(cwd), ...visible]).map((path) => [path, 'deny']),
    ...visible.map((path) => [path, 'read']),
    [':tmpdir', 'write'],
  ].map(([path, mode]) => JSON.stringify(path) + '=' + JSON.stringify(mode))
  return [
    '--json',
    '--ignore-user-config',
    ...[
      'default_permissions="hive"',
      `permissions.hive.filesystem={${access.join(',')},":workspace_roots"={"."="write"}}`,
      'permissions.hive.network.enabled=false',
      'approval_policy="never"',
      'web_search="disabled"',
    ].flatMap((value) => ['-c', value]),
  ]
}

// The agent runs project code, so it only sees what it needs to start and sign in.
function environment(temp: string) {
  const { LANG, CODEX_HOME } = process.env
  return {
    HOME: homedir(),
    PATH: join(toolchain, 'bin') + delimiter + process.env.PATH,
    TMPDIR: temp,
    // The user's Git config is in the hidden home folder, where Git would fail on it.
    GIT_CONFIG_GLOBAL: '/dev/null',
    ...(LANG && { LANG }),
    ...(CODEX_HOME && { CODEX_HOME }),
  }
}

type Item = {
  type?: string
  text?: string
  command?: string
  exit_code?: number | null
  changes?: { path: string }[]
}
type Line = {
  type?: string
  thread_id?: string
  item?: Item
  usage?: Record<string, number>
  message?: string
  error?: { message?: string }
}

function progress(line: Line): AgentEvent | undefined {
  const { item } = line
  if (line.type === 'thread.started' && line.thread_id) return { type: 'started', session: line.thread_id }
  if (item?.type === 'command_execution' && item.command) {
    if (line.type === 'item.started') return { type: 'command', command: item.command }
    if (line.type === 'item.completed')
      return { type: 'command', command: item.command, ...(item.exit_code != null && { exitCode: item.exit_code }) }
  }
  if (line.type !== 'item.completed') return
  if (item?.type === 'file_change' && item.changes) return { type: 'files', paths: item.changes.map((c) => c.path) }
  if (item?.type === 'agent_message' && item.text) return { type: 'message', text: item.text }
}

/** Runs the user's own Codex CLI, which keeps handling its sign-in and billing. */
export function codex(cli: string): Agent {
  return {
    start({ cwd, prompt, session, readable = [], timeoutMs = 30 * 60_000, onEvent }) {
      const args = ['exec', ...(session ? ['resume'] : []), ...limits(cwd, readable), ...(session ? [session] : []), '-']
      // Its own process group lets us find commands that outlive the agent.
      const temp = realpathSync(mkdtempSync(join(tmpdir(), 'hive-agent-')))
      const child = spawn(cli, args, { cwd, env: environment(temp), detached: true })
      const state: Omit<AgentResult, 'outcome'> = { session: session ?? null, message: null, usage: null }
      let ended: 'stopped' | 'timeout' | undefined
      let completed = false
      let limited = false

      const end = (reason: 'stopped' | 'timeout') => {
        if (ended || !child.pid || child.exitCode !== null) return
        ended = reason
        killTree(child.pid)
      }
      const timer = setTimeout(end, timeoutMs, 'timeout')
      const lines = createInterface({ input: child.stdout })
      lines.on('line', (text) => {
        let line: Line
        try {
          line = JSON.parse(text)
        } catch {
          return
        }
        if (line.type === 'turn.completed') {
          completed = true
          state.usage = line.usage ?? null
        }
        if (line.type === 'turn.failed' || line.type === 'error')
          limited ||= /rate limit|usage limit|429/i.test(line.error?.message ?? line.message ?? '')
        const event = progress(line)
        if (!event) return
        if (event.type === 'started') state.session = event.session
        if (event.type === 'message') state.message = event.text
        onEvent?.(event)
      })
      child.stderr.resume()
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)

      const result = new Promise<AgentResult>((resolve) => {
        const finish = (outcome: AgentResult['outcome'], error?: AgentResult['error']) => {
          clearTimeout(timer)
          rmSync(temp, { recursive: true, force: true })
          resolve({ outcome, ...state, ...(error && { error }) })
        }
        child.once('error', () => finish('failed', 'AGENT_MISSING'))
        // Commands left behind would hold the output open, so end them as soon as the agent exits.
        child.once('exit', () => {
          try {
            process.kill(-child.pid!, 'SIGKILL')
          } catch {
            // Nothing was left.
          }
        })
        child.once('close', (code) => {
          if (ended === 'stopped') finish('stopped')
          else if (ended === 'timeout') finish('failed', 'TIMEOUT')
          else if (limited) finish('failed', 'RATE_LIMIT')
          else if (code !== 0) finish('failed', 'AGENT_FAILED')
          else if (!completed) finish('failed', 'INCOMPLETE')
          else finish('finished')
        })
      })
      return { stop: () => end('stopped'), result }
    },
  }
}
