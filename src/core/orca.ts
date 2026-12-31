import type { AgentRun } from './agent-cli.ts'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function orcaResult(stdout: string): Record<string, unknown> {
  let response: unknown
  try {
    response = JSON.parse(stdout)
  } catch {
    throw new Error('Orca CLI returned invalid JSON. Check the chat before resuming.')
  }
  if (!record(response) || response.ok !== true || !record(response.result)) {
    throw new Error('Orca CLI did not confirm success. Check the chat before resuming.')
  }
  return response.result
}

export async function orcaWorkspace(run: AgentRun): Promise<string> {
  const workspace = orcaResult(await run(['worktree', 'show', '--worktree', 'current', '--json'], { readOnly: true }))
  if (!record(workspace.worktree) || typeof workspace.worktree.id !== 'string' || workspace.worktree.id.trim() === '') {
    throw new Error('Orca did not identify the configured workspace. No event text was sent.')
  }
  return workspace.worktree.id
}
