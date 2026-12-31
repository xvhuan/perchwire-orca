import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Signal, Snapshot, Source, Target } from './contracts.ts'

type RecordValue = Record<string, unknown>

const execute = promisify(execFile)
const failures = new Set(['failure', 'timed_out', 'action_required', 'startup_failure'])

function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('GitHub returned an invalid response')
  }
  return value as RecordValue
}

function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('GitHub returned an incomplete response')
  }
  return value
}

function identifier(value: unknown): string {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error('GitHub returned an invalid event identifier')
  }
  return String(value)
}

function rows(value: unknown, field?: string): RecordValue[] {
  if (!Array.isArray(value)) throw new Error('GitHub returned invalid pagination')
  return value.flatMap((page: unknown) => {
    const entries = field ? record(page)[field] : page
    if (!Array.isArray(entries)) throw new Error('GitHub returned an invalid event list')
    return entries.map(record)
  })
}

function bodyText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/<!--[\s\S]*?-->/g, '').trim() : ''
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function version(...values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 20)
}

function author(entry: RecordValue, account: string, head?: string): string | undefined {
  if (!entry.user) return undefined
  const user = record(entry.user)
  const login = required(user.login)
  if (login.toLowerCase() === account.toLowerCase()) return undefined
  const bot = user.type === 'Bot' || /\[bot\]$/i.test(login)
  if (!bot) return login
  if (!/^coderabbitai(?:\[bot\])?$/i.test(login)) return undefined
  if (head && typeof entry.commit_id === 'string' && entry.commit_id !== head) return undefined
  if (head && entry.line === null && entry.position === null) return undefined
  const body = compact(bodyText(entry.body))
  if (body.length < 350 && /^(?:review (?:is )?in progress|currently (?:processing|reviewing)|rate limit exceeded|review skipped)\b/i.test(body)) {
    return undefined
  }
  return login
}

function discussion(entry: RecordValue, type: 'comment' | 'inline' | 'review', account: string, head?: string): Signal | undefined {
  const actor = author(entry, account, head)
  if (!actor) return undefined
  const body = bodyText(entry.body)
  const reviewState = type === 'review' ? required(entry.state).toUpperCase() : ''
  if (type === 'review' && !['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'].includes(reviewState)) return undefined
  if (!body && !['APPROVED', 'CHANGES_REQUESTED'].includes(reviewState)) return undefined
  const location = type === 'inline' && typeof entry.path === 'string'
    ? `${entry.path}${typeof entry.line === 'number' ? `:${entry.line}` : ''}: `
    : ''
  const prefix = reviewState ? `${reviewState.toLowerCase().replaceAll('_', ' ')}: ` : location
  return {
    id: `github:${type}:${identifier(entry.id)}:${version(body, reviewState, type === 'inline' ? entry.path : '')}`,
    type,
    at: required(entry.updated_at ?? entry.submitted_at ?? entry.created_at),
    url: required(entry.html_url),
    actor,
    summary: compact(`${prefix}${body}`).slice(0, 1000),
  }
}

function failedCheck(entry: RecordValue, head: string, fallbackUrl: string): Signal | undefined {
  if (entry.head_sha !== head || entry.status !== 'completed' || !failures.has(String(entry.conclusion))) return undefined
  const name = required(entry.name)
  const conclusion = required(entry.conclusion)
  return {
    id: `github:check:${identifier(entry.id)}:${version(head, conclusion, entry.completed_at)}`,
    type: 'ci_failure',
    at: required(entry.completed_at),
    url: typeof entry.html_url === 'string' ? entry.html_url : typeof entry.details_url === 'string' ? entry.details_url : fallbackUrl,
    actor: entry.app ? String(record(entry.app).slug ?? 'GitHub Checks') : 'GitHub Checks',
    summary: `${name}: ${conclusion.replaceAll('_', ' ')}`.slice(0, 1000),
  }
}

function failedStatuses(entries: RecordValue[], head: string, fallbackUrl: string): Signal[] {
  const latest = new Map<string, RecordValue>()
  for (const entry of entries) {
    const context = required(entry.context)
    const previous = latest.get(context)
    const timestamp = required(entry.updated_at ?? entry.created_at)
    if (!previous || timestamp > required(previous.updated_at ?? previous.created_at)
      || (timestamp === required(previous.updated_at ?? previous.created_at) && Number(entry.id) > Number(previous.id))) {
      latest.set(context, entry)
    }
  }
  return [...latest.values()].filter(entry => entry.state === 'failure' || entry.state === 'error').map(entry => ({
    id: `github:status:${identifier(entry.id)}:${version(head, entry.state)}`,
    type: 'ci_failure',
    at: required(entry.updated_at ?? entry.created_at),
    url: typeof entry.target_url === 'string' && entry.target_url ? entry.target_url : fallbackUrl,
    summary: compact(`${required(entry.context)}: ${typeof entry.description === 'string' ? entry.description : required(entry.state)}`).slice(0, 1000),
  }))
}

function validateTarget(target: Target, account: string): void {
  if (target.account.toLowerCase() !== account.toLowerCase()) throw new Error('GitHub target account does not match the configured account')
  if (!/^[a-z\d][a-z\d-]{0,38}\/[a-z\d._-]{1,100}$/i.test(target.repository)
    || ['.', '..'].includes(target.repository.split('/')[1] ?? '')) {
    throw new Error('GitHub target must use an owner/repository name on GitHub.com')
  }
  if (!['pr', 'issue'].includes(target.kind) || !Number.isSafeInteger(target.number) || target.number < 1) {
    throw new Error('GitHub target must identify a pull request or issue number')
  }
}

export function createGitHubSource(options: { account: string; wrapper?: string }): Source {
  if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(options.account)) throw new Error('A valid GitHub account is required')
  const account = options.account
  const wrapper = options.wrapper?.startsWith('~/') ? join(homedir(), options.wrapper.slice(2)) : options.wrapper
  let authenticated: Promise<void> | undefined

  async function api(endpoint: string, label: string, deadline: number, paginate = false): Promise<unknown> {
    const timeout = Math.min(20_000, deadline - Date.now())
    if (timeout <= 0) throw new Error('GitHub read exceeded its 60-second time limit')
    const args = ['api', '--hostname', 'github.com', '--method', 'GET', '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28']
    if (paginate) args.push('--paginate', '--slurp')
    args.push(endpoint)
    let stdout: string
    try {
      const result = await execute(wrapper || 'gh', wrapper ? [account, 'gh', ...args] : args, {
        encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      })
      stdout = result.stdout
    } catch {
      throw new Error(`GitHub API request failed while reading ${label}; check account access, rate limits, and connectivity`)
    }
    try {
      return JSON.parse(stdout) as unknown
    } catch {
      throw new Error(`GitHub returned invalid JSON while reading ${label}`)
    }
  }

  async function authenticate(deadline: number): Promise<void> {
    if (!authenticated) {
      authenticated = (async () => {
        const user = record(await api('user', 'the authenticated account', deadline))
        if (required(user.login).toLowerCase() !== account.toLowerCase()) {
          throw new Error('The authenticated GitHub user does not match the configured account')
        }
      })().catch((error: unknown) => {
        authenticated = undefined
        throw error
      })
    }
    await authenticated
  }

  return {
    async read(target: Target): Promise<Snapshot> {
      validateTarget(target, account)
      const deadline = Date.now() + 60_000
      await authenticate(deadline)
      const base = `repos/${target.repository}`
      const itemPath = `${base}/${target.kind === 'pr' ? 'pulls' : 'issues'}/${target.number}`
      const item = record(await api(itemPath, 'the tracked item', deadline))
      if (target.kind === 'issue' && item.pull_request) throw new Error('The tracked issue is a pull request; use a pull request target')
      const title = required(item.title)
      const url = required(item.html_url)
      if (item.state !== 'open' && item.state !== 'closed') throw new Error('GitHub returned an invalid item state')
      const state = target.kind === 'pr' && item.merged_at ? 'merged' : item.state
      const head = target.kind === 'pr' ? required(record(item.head).sha) : undefined
      if (head && !/^[a-f\d]{40,64}$/i.test(head)) throw new Error('GitHub returned an invalid head commit')
      const comments = rows(await api(`${base}/issues/${target.number}/comments?per_page=100`, 'comments', deadline, true))
      const signals: Signal[] = comments.flatMap(entry => discussion(entry, 'comment', account) ?? [])
      if (head) {
        const [inline, reviews, checks, statuses] = await Promise.all([
          api(`${itemPath}/comments?per_page=100`, 'inline review comments', deadline, true),
          api(`${itemPath}/reviews?per_page=100`, 'reviews', deadline, true),
          api(`${base}/commits/${head}/check-runs?per_page=100&filter=latest`, 'head check runs', deadline, true),
          api(`${base}/commits/${head}/status?per_page=100`, 'head commit statuses', deadline, true),
        ])
        signals.push(...rows(inline).flatMap(entry => discussion(entry, 'inline', account, head) ?? []))
        signals.push(...rows(reviews).flatMap(entry => discussion(entry, 'review', account, head) ?? []))
        signals.push(...rows(checks, 'check_runs').flatMap(entry => failedCheck(entry, head, url) ?? []))
        signals.push(...failedStatuses(rows(statuses, 'statuses'), head, url))
      }
      return {
        state, title, url, ...(head ? { head } : {}),
        signals: [...new Map(signals.map(signal => [signal.id, signal])).values()].sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id)),
      }
    },
  }
}
