/**
 * Headless task manager.
 *
 * Each task is one `dsh --profile headless --json` child process. The prompt
 * travels on stdin so it never reaches a shell command line; the NDJSON event
 * stream on stdout is projected into a small in-memory state, while the raw
 * stream is appended to a per-task log file for later inspection.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const MAX_EVENTS_IN_MEMORY = 200
const MAX_STDERR_BYTES = 64 * 1024
const MAX_RESULT_CHARS = 200_000

export class TaskCapacityError extends Error {}

function quoteForCmd(value) {
  if (/[\x22&|<>^%!\r\n]/.test(value)) throw new Error(`unsafe argument for cmd.exe: ${value}`)
  return /\s/.test(value) ? `"${value}"` : value
}

/**
 * Fold one `dsh --profile headless --json` event into the task state.
 * @param {{sessionId: string|null, answer: string, finalReason: any, toolCalls: number, events: any[]}} task
 * @param {any} event parsed NDJSON event
 */
export function applyEvent(task, event) {
  switch (event?.type) {
    case 'session':
      if (typeof event.sessionId === 'string') task.sessionId = event.sessionId
      break
    case 'text':
      if (typeof event.text === 'string') {
        task.answer += event.text
        if (task.answer.length > MAX_RESULT_CHARS * 4) task.answer = task.answer.slice(-MAX_RESULT_CHARS * 2)
      }
      break
    case 'tool_call':
      task.toolCalls++
      break
    case 'final':
      if (typeof event.sessionId === 'string') task.sessionId = event.sessionId
      if (typeof event.text === 'string') {
        task.answer = event.text
        if (!task.sessionId && typeof event.session_id === 'string') task.sessionId = event.session_id
      }
      task.finalReason = event.reason ?? task.finalReason
      break
    case 'error':
      task.finalReason = { kind: 'error', message: event.message ?? '' }
      break
    default:
      break
  }
  task.events.push({
    type: event?.type,
    at: Date.now(),
    text: typeof event?.text === 'string' ? event.text.slice(0, 500) : undefined,
    name: event?.name ?? event?.tool ?? undefined,
  })
  if (task.events.length > MAX_EVENTS_IN_MEMORY) task.events.shift()
}

export class TaskManager {
  /**
   * @param {object} options
   * @param {string} options.dshCommand
   * @param {string} options.stateDir
   * @param {number} options.maxConcurrent
   * @param {number} options.taskTimeoutMs
   * @param {string} options.permissionMode
   * @param {'ask'|'never'} options.approvalPolicy
   * @param {Record<string, string>} options.env
   * @param {string[]} [options.extraArgs] extra launcher arguments, e.g. `--patch`
   * @param {(message: string) => void} [options.log]
   */
  constructor({
    dshCommand = 'dsh',
    stateDir,
    maxConcurrent = 2,
    taskTimeoutMs = 30 * 60 * 1000,
    permissionMode = 'workspace-write',
    approvalPolicy = 'never',
    env = {},
    extraArgs = [],
    log = () => {},
  }) {
    this.dshCommand = dshCommand
    this.maxConcurrent = maxConcurrent
    this.taskTimeoutMs = taskTimeoutMs
    this.permissionMode = permissionMode
    this.approvalPolicy = approvalPolicy
    this.env = env
    this.extraArgs = extraArgs
    this.log = log
    this.stateDir = stateDir
    this.tasks = new Map()
    fs.mkdirSync(stateDir, { recursive: true })
  }

  runningCount() {
    let n = 0
    for (const task of this.tasks.values()) if (task.status === 'running') n++
    return n
  }

  /**
   * Start one task. `cwd` must already be an absolute, existing directory.
   * @returns {{taskId: string, sessionId: string | null, status: string}}
   */
  start({ prompt, cwd, modelPatch }) {
    if (typeof prompt !== 'string' || prompt.trim() === '') throw new Error('prompt must be a non-empty string')
    if (this.runningCount() >= this.maxConcurrent) {
      throw new TaskCapacityError(`task capacity reached (${this.maxConcurrent} running); wait for one to finish`)
    }
    return this.#spawn({ prompt, cwd, sessionId: null, modelPatch })
  }

  /**
   * Continue a finished task's session with a new prompt.
   */
  send({ taskId, prompt }) {
    const task = this.#require(taskId)
    if (task.status === 'running') throw new Error('task still running; cancel it or wait for the result')
    if (!task.sessionId) throw new Error('task has no session id to resume')
    if (typeof prompt !== 'string' || prompt.trim() === '') throw new Error('prompt must be a non-empty string')
    if (this.runningCount() >= this.maxConcurrent) {
      throw new TaskCapacityError(`task capacity reached (${this.maxConcurrent} running); wait for one to finish`)
    }
    return this.#spawn({ prompt, cwd: task.cwd, sessionId: task.sessionId, previousTaskId: taskId })
  }

  status({ taskId }) {
    return this.#summary(this.#require(taskId))
  }

  result({ taskId, maxChars = MAX_RESULT_CHARS }) {
    const task = this.#require(taskId)
    const summary = this.#summary(task)
    const answer = task.answer.slice(0, Math.max(1, Math.min(Number(maxChars) || MAX_RESULT_CHARS, MAX_RESULT_CHARS)))
    return {
      ...summary,
      answer,
      answerTruncated: task.answer.length > answer.length,
      finalReason: task.finalReason,
      logPath: task.logPath,
      changedFiles: task.changedFiles,
    }
  }

  list() {
    return [...this.tasks.values()].map((task) => this.#summary(task))
  }

  cancel({ taskId }) {
    const task = this.#require(taskId)
    if (task.status !== 'running') return { taskId, status: task.status, cancelled: false }
    task.cancelled = true
    task.status = 'cancelled'
    this.#kill(task)
    this.log(`task ${taskId} cancelled`)
    return { taskId, status: 'cancelled', cancelled: true }
  }

  shutdown() {
    for (const task of this.tasks.values()) if (task.status === 'running') this.#kill(task)
  }

  #require(taskId) {
    const task = this.tasks.get(taskId)
    if (!task) throw new Error(`unknown task: ${String(taskId)}`)
    return task
  }

  #summary(task) {
    return {
      taskId: task.id,
      sessionId: task.sessionId,
      status: task.status,
      cwd: task.cwd,
      startedAt: task.startedAt,
      endedAt: task.endedAt,
      exitCode: task.exitCode,
      timedOut: task.timedOut,
      toolCalls: task.toolCalls,
      lastEvent: task.events.at(-1) ?? null,
      stderrTail: task.stderr.slice(-4000),
      logPath: task.logPath,
    }
  }

  #spawn({ prompt, cwd, sessionId, previousTaskId, modelPatch }) {
    const id = `task-${randomUUID().slice(0, 8)}`
    const logPath = path.join(this.stateDir, `${id}.jsonl`)
    const logStream = fs.createWriteStream(logPath, { flags: 'a' })

    const args = [
      '--profile',
      'headless',
      // Launcher options must precede the headless app's own flags.
      ...this.extraArgs,
      ...(modelPatch ? ['--patch', modelPatch] : []),
      '--json',
      '--approval-policy',
      this.approvalPolicy,
      '--permission-mode',
      this.permissionMode,
      ...(sessionId ? ['--session-id', sessionId] : []),
      '-',
    ]

    const env = { ...process.env, ...this.env }
    const windows = process.platform === 'win32'
    let command = this.dshCommand
    if (windows && !/\.(exe|cmd|bat)$/i.test(command)) command = `${command}.cmd`

    this.log(`spawn ${id} cwd=${cwd} resume=${sessionId ?? 'new'}`)
    let child
    if (windows) {
      // `cmd.exe /d /s /c "<line>"` strips the outer quotes when the line starts
      // with one, so keep the launcher bare and quote only values with spaces.
      const line = [command, ...args].map(quoteForCmd).join(' ')
      child = spawn(line, { cwd, env, windowsHide: true, shell: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } else {
      child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    }

    const task = {
      id,
      sessionId: sessionId ?? null,
      cwd,
      status: 'running',
      startedAt: new Date().toISOString(),
      endedAt: null,
      exitCode: null,
      timedOut: false,
      cancelled: false,
      answer: '',
      finalReason: null,
      toolCalls: 0,
      changedFiles: [],
      events: [],
      stderr: '',
      logPath,
      child,
      previousTaskId: previousTaskId ?? null,
      timer: null,
    }
    this.tasks.set(id, task)

    task.timer = setTimeout(() => {
      if (task.status !== 'running') return
      task.timedOut = true
      task.status = 'timed-out'
      this.log(`task ${id} timed out after ${this.taskTimeoutMs}ms`)
      this.#kill(task)
    }, this.taskTimeoutMs)

    child.stdin.on('error', () => {})
    child.stdin.end(prompt)

    const stdout = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    stdout.on('line', (line) => {
      if (!line.trim()) return
      logStream.write(`${line}\n`)
      this.#handleEvent(task, line)
    })

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8')
      task.stderr += text
      if (task.stderr.length > MAX_STDERR_BYTES) task.stderr = task.stderr.slice(-MAX_STDERR_BYTES)
    })

    child.on('error', (error) => {
      task.stderr += `\nspawn error: ${error.message}\n`
      task.status = 'failed'
      task.finalReason = { kind: 'spawn-error', message: error.message }
      this.#finish(task, null)
    })

    child.on('close', (code, signal) => {
      if (task.status === 'running') {
        task.status = code === 0 ? 'completed' : 'failed'
      }
      task.finalReason ??= code === 0 ? { kind: 'completed' } : { kind: 'exit', code, signal }
      this.#finish(task, code)
    })

    return { taskId: id, sessionId: task.sessionId, status: task.status, cwd, logPath }
  }

  #handleEvent(task, line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    applyEvent(task, event)
  }

  #finish(task, code) {
    if (task.timer) clearTimeout(task.timer)
    task.exitCode = typeof code === 'number' ? code : task.exitCode
    task.endedAt ??= new Date().toISOString()
    task.finished = true
    if (task.status === 'running') task.status = 'failed'
    this.log(`task ${task.id} -> ${task.status} (exit=${task.exitCode})`)
  }

  #kill(task) {
    const child = task.child
    if (!child || child.killed) return
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } else {
        child.kill('SIGTERM')
        setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            /* already gone */
          }
        }, 3000).unref?.()
      }
    } catch (error) {
      this.log(`kill failed: ${error?.message ?? error}`)
    }
  }
}