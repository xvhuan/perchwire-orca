import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { orcaWorkspace } from './orca.ts'
import { checkOrcaBot } from './orca-bot.ts'

export type AgentRoute = { type: 'orca-bot'; project: string; botId: string; command?: string }
export type AgentRun = (args: string[], options?: { input?: string; readOnly?: boolean; transportOnly?: boolean }) => Promise<string>

export function findCommand(name: string): string | null {
  if (process.platform === 'win32' && !isAbsolute(name)) name += '.exe'
  const paths = isAbsolute(name) ? [name] : (process.env.PATH ?? '').split(delimiter)
    .filter(directory => isAbsolute(directory)).map(directory => join(directory, name))
  for (const path of paths) {
    try {
      if (!statSync(path).isFile()) continue
      accessSync(path, constants.X_OK)
      return path
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(code ?? '')) throw error
    }
  }
  return null
}

export function agentCommand(route: AgentRoute): string {
  if (!statSync(route.project, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('The configured project directory is unavailable.')
  }
  const name = process.platform === 'linux' ? 'orca-ide' : 'orca'
  const command = findCommand(route.command ?? name)
  if (!command) throw new Error(`${name} not found or not executable. Install it or specify its absolute path.`)
  return command
}

export async function checkAgent(route: AgentRoute): Promise<void> {
  const run = agentProcess(route)
  await orcaWorkspace(run)
  await checkOrcaBot(run, route.botId)
}

export class NotStarted extends Error {}

export function agentProcess(route: AgentRoute): AgentRun {
  const executable = agentCommand(route)
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['ORCA_USER_DATA_PATH', 'HOME', 'USER', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'XDG_RUNTIME_DIR', 'XDG_STATE_HOME', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return (args, options) => new Promise((resolve, reject) => {
    let started = false
    const child = execFile(executable, args, {
      cwd: route.project, env, encoding: 'utf8', windowsHide: true, timeout: 20_000,
      killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      if (!started) return reject(new NotStarted('Could not launch ' + route.type + ' CLI.'))

      reject(new Error(route.type + ' CLI failed. Check host status, CLI version and project permissions.'))
    })
    child.once('spawn', () => { started = true })
    child.stdin?.on('error', () => reject(new Error(route.type + ' CLI input failed.')))
    child.stdin?.end(options?.input)
  })
}
