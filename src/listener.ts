import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize } from 'node:path'
import { agentProcess, checkAgent, type AgentRoute } from './core/agent-cli.ts'
import { createAgentDestination } from './core/agent-destination.ts'
import { discoverGitHub, githubLogin, isPublicRepository } from './core/discovery.ts'
import { createGitHubSource } from './core/github.ts'
import { orcaResult } from './core/orca.ts'
import { Relay } from './core/relay.ts'
import type { Activity, Binding, Choices } from './protocol.ts'

function route(binding: Binding): AgentRoute {
  return { type: 'orca-bot', project: binding.inbox, botId: binding.botId, command: process.env.ORCA_CLI_COMMAND }
}

async function listBots() {
  const run = agentProcess({ type: 'orca-bot', project: homedir(), botId: '', command: process.env.ORCA_CLI_COMMAND })
  const { bots } = orcaResult(await run(['bot', 'list', '--json'], { readOnly: true }))
  if (!Array.isArray(bots)) throw new Error('Invalid Orca bot list')
  return bots.filter(bot => bot && bot.paused === false && /^[a-zA-Z0-9_-]{8,128}$/.test(bot.id)
    && typeof bot.name === 'string').map(({ id, name }) => ({ id: String(id), name: String(name) }))
}

export async function choices(): Promise<Choices> {
  const [login, bots] = await Promise.allSettled([githubLogin(), listBots()])
  return {
    account: login.status === 'fulfilled' ? login.value : '',
    bots: bots.status === 'fulfilled' ? bots.value : [],
    unavailable: bots.status === 'rejected',
  }
}

export async function validate(binding: Binding): Promise<Binding> {
  if (!binding || typeof binding.botId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(binding.botId)
      || typeof binding.inbox !== 'string' || !isAbsolute(binding.inbox) || binding.inbox.includes('\0')) {
    throw new Error('Invalid binding')
  }
  const verified = { account: binding.account, botId: binding.botId, inbox: normalize(binding.inbox) }
  await checkAgent(route(verified))
  return verified
}

export function profile(binding: Binding) {
  return createHash('sha256').update(JSON.stringify([binding.account.toLowerCase(), binding.botId, binding.inbox])).digest('hex')
}

export async function scan(binding: Binding, signal: AbortSignal, record: (item: Activity) => void) {
  const { account } = binding
  const items = await discoverGitHub(account)
  if (signal.aborted) return null
  const source = createGitHubSource({ account })
  const key = profile(binding)
  const root = join(process.env.ORCA_USER_DATA_PATH || homedir(), '.perchwire-orca')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const relay = new Relay(join(root, key + '.sqlite'))
  let failures = 0
  try {
    const target = createAgentDestination(route(binding), relay.sessions)
    const jobs = relay.planDiscovery({ account, route: key }, items, new Set())
    for (const { item, missing, fresh } of jobs) {
      if (signal.aborted) return null
      try {
        if (missing && !await isPublicRepository(item)) continue
        const { repository, kind, number } = item
        const result = await relay.poll({ account, repository, kind, number, route: key }, source, {
          async send(delivery) {
            signal.throwIfAborted()
            await target.send(delivery)
            record({ ref: repository + ' #' + number, type: delivery.signal.type, at: delivery.signal.at })
          },
        }, fresh)
        relay.finishDiscovery(item, result.state)
      } catch (error) {
        if (signal.aborted) return null
        failures++
        console.warn('Perchwire:', item.repository, item.number, error instanceof Error ? error.message : 'Check failed')
      }
    }
    return failures ? 'partial' as const : null
  } finally {
    relay.close()
  }
}
