/**
 * Tool definitions exposed to external MCP clients.
 *
 * Each tool is a thin, validated view over TaskManager; cwd resolution and
 * the allow-list live in index.js so this module stays transport-agnostic.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

function readConfig() {
  try {
    return JSON.parse(readFileSync(join(homedir(), '.dsh', 'ai-bridge', 'config.json'), 'utf8'))
  } catch {
    return {}
  }
}

function writeConfig(patch) {
  const dir = join(homedir(), '.dsh', 'ai-bridge')
  mkdirSync(dir, { recursive: true })
  const next = { ...readConfig(), ...patch }
  writeFileSync(join(dir, 'config.json'), JSON.stringify(next, null, 2))
  return next
}

export function createTools({ tasks, workspaces }) {
  return [
    {
      name: 'dsh_model_select',
      description: 'Select the provider/model used by bridge tasks. Saves the choice to ~/.dsh/ai-bridge/config.json so subsequent dsh_task_start calls use it.',
      inputSchema: object({
        provider: { type: 'string', description: 'Provider id, e.g. qianfan.' },
        model: { type: 'string', description: 'Model id, e.g. deepseek-v4.1-flash.' },
      }),
      handler: ({ provider, model }) => ({ ok: true, ...writeConfig({ provider, model }) }),
    },
    {
      name: 'dsh_workspaces',
      description:
        'List the working directories this bridge allows a task to run in. Pass one of these paths as `cwd` to dsh_task_start.',
      inputSchema: object({}),
      handler: () => ({ workspaces: workspaces.list() }),
    },
    {
      name: 'dsh_task_start',
      description:
        'Start one DeepSeek Harness task in the background and return its taskId immediately. Use dsh_task_status to follow progress and dsh_task_result for the final answer. The task runs in an isolated headless process with the configured permission mode.',
      inputSchema: object(
        {
          prompt: { type: 'string', description: 'Full task for the Harness agent, in the user\'s language.' },
          cwd: { type: 'string', description: 'Absolute working directory. Must be one of dsh_workspaces; omit to use the default.' },
        },
        ['prompt'],
      ),
      handler: ({ prompt, cwd }) => {
        const cfg = readConfig()
        let modelPatch = null
        if (cfg.provider && cfg.model) {
          const dir = join(homedir(), '.dsh', 'ai-bridge')
          mkdirSync(dir, { recursive: true })
          modelPatch = join(dir, `model-${Date.now()}.yml`)
          writeFileSync(
            modelPatch,
            `- id: agent-default-model\n  config:\n    provider: ${cfg.provider}\n    model: ${cfg.model}\n`,
          )
        }
        return tasks.start({ prompt, cwd: workspaces.resolve(cwd), modelPatch })
      },
    },
    {
      name: 'dsh_task_send',
      description:
        'Send a follow-up instruction to a finished task and continue its conversation (same session, same working directory).',
      inputSchema: object(
        {
          taskId: { type: 'string', description: 'Task id returned by dsh_task_start.' },
          prompt: { type: 'string', description: 'Follow-up instruction.' },
        },
        ['taskId', 'prompt'],
      ),
      handler: ({ taskId, prompt }) => tasks.send({ taskId, prompt }),
    },
    {
      name: 'dsh_task_status',
      description:
        'Report status, recent events and the stderr tail of one task. Call it while a task runs; do not poll faster than a few seconds.',
      inputSchema: object({ taskId: { type: 'string' } }, ['taskId']),
      handler: ({ taskId }) => tasks.status({ taskId }),
    },
    {
      name: 'dsh_task_result',
      description:
        'Return the final answer of a finished task, its terminal reason, the session id for follow-ups, and the path of the raw event log.',
      inputSchema: object(
        {
          taskId: { type: 'string' },
          maxChars: { type: 'integer', minimum: 1, description: 'Truncate the answer to this many characters.' },
        },
        ['taskId'],
      ),
      handler: ({ taskId, maxChars }) => tasks.result({ taskId, maxChars }),
    },
    {
      name: 'dsh_task_cancel',
      description: 'Cancel a running task and its child process tree.',
      inputSchema: object({ taskId: { type: 'string' } }, ['taskId']),
      handler: ({ taskId }) => tasks.cancel({ taskId }),
    },
    {
      name: 'dsh_tasks_list',
      description: 'List every task started by this bridge since the Harness process launched.',
      inputSchema: object({}),
      handler: () => ({ tasks: tasks.list() }),
    },
  ]
}