import type { AgentRun } from './agent-cli.ts'
import type { Delivery } from './contracts.ts'
import { orcaResult, orcaWorkspace } from './orca.ts'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value)
}

export async function selectOrcaBot(run: AgentRun, selector: string) {
  const { bots } = orcaResult(await run(['bot', 'list', '--json'], { readOnly: true }))
  if (!Array.isArray(bots)) throw new Error('Invalid Orca Bot list.')
  const matches = bots.filter(object).filter(bot => bot.id === selector || bot.name === selector)
  const bot = matches[0]
  if (matches.length !== 1 || !bot || !identifier(bot.id) || typeof bot.name !== 'string') {
    throw new Error('Select one local Orca Bot by exact name or ID. Check bot list --json.')
  }
  if (bot.paused !== false) throw new Error('Orca Bot is paused or unavailable.')
  return { id: bot.id, name: bot.name }
}

async function botChats(run: AgentRun, botId: string) {
  const { chats } = orcaResult(await run(['bot', 'chats', '--bot', botId, '--json'], { readOnly: true }))
  if (!Array.isArray(chats) || !chats.every(chat => object(chat) && identifier(chat.id))) {
    throw new Error('Orca did not return the Bot chats.')
  }
  return chats as Record<string, unknown>[]
}

export async function checkOrcaBot(run: AgentRun, botId: string) {
  const bot = await selectOrcaBot(run, botId)
  if (bot.id !== botId) throw new Error('The saved Orca Bot no longer exists.')
  return botChats(run, botId)
}

function ensureChat(chats: Record<string, unknown>[], id: string) {
  const chat = chats.find(entry => entry.id === id)
  if (!chat || chat.closed !== false || chat.home !== false) {
    throw new Error('The saved chat is not an open, non-Home chat of this Orca Bot. Check its Chats tab.')
  }
}

export async function deliverOrcaBot(
  run: AgentRun, botId: string, session: string | undefined, prompt: string, delivery: Delivery,
  onCreated: (session: string) => void,
): Promise<string> {
  const workspace = await orcaWorkspace(run)
  const chats = await checkOrcaBot(run, botId)
  if (session !== undefined) {
    if (!identifier(session)) throw new Error('Invalid Orca Bot chat ID.')
    ensureChat(chats, session)
  }
  const { account, repository, kind, number } = delivery.target
  const subject = `Perchwire · ${account} · ${repository} ${kind === 'pr' ? 'PR' : 'Issue'} #${number}`
  const { terminal } = orcaResult(await run([
    'terminal', 'create', '--worktree', 'id:' + workspace, '--title', 'Perchwire', '--json',
  ], { transportOnly: true }))
  if (!object(terminal) || typeof terminal.handle !== 'string' || !/^term_[a-zA-Z0-9_-]+$/.test(terminal.handle)) {
    throw new Error('Orca did not create a sender terminal.')
  }
  const sender = terminal.handle
  try {
    if (terminal.worktreeId !== workspace) throw new Error('Orca sender workspace mismatch.')
    const { message } = orcaResult(await run([
      'orchestration', 'send', '--from', sender, '--to', 'bot:' + botId, '--type', 'handoff',
      '--chat', session ?? 'new', '--subject', subject, '--body-file', '-', '--json', '--full',
    ], { input: prompt }))
    if (!object(message) || message.type !== 'handoff' || message.from_handle !== sender
      || message.subject !== subject || message.delivery_contract !== 'current_delivery'
      || !identifier(message.id) || typeof message.to_handle !== 'string'
      || !message.to_handle.startsWith('orca_session_id:')) {
      throw new Error('Orca did not confirm the Bot handoff.')
    }
    const id = message.to_handle.slice('orca_session_id:'.length)
    if (!identifier(id) || (session ? id !== session : chats.some(chat => chat.id === id))) {
      throw new Error('Orca returned an unexpected Bot chat ID.')
    }
    if (!session) {
      ensureChat(await botChats(run, botId), id)
      onCreated(id)
    }
    return id
  } finally {
    try {
      const { close } = orcaResult(await run(['terminal', 'close', '--terminal', sender, '--json'], { transportOnly: true }))
      if (!object(close) || close.handle !== sender) throw new Error('Close not confirmed.')
    } catch {
      console.warn('Could not confirm closure of the temporary Perchwire terminal. Check Orca.')
    }
  }
}
