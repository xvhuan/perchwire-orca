import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Discovered } from './contracts.ts'

const exec = promisify(execFile)

async function github(args: string[], account?: string, wrapper?: string) {
  if (wrapper && !account) throw new Error('Specify an account for the GitHub wrapper.')
  try {
    const command = ['api', '--hostname', 'github.com', ...args]
    const result = await exec(wrapper ?? 'gh', wrapper ? [account!, 'gh', ...command] : command, {
      timeout: 45_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    })
    return JSON.parse(result.stdout)
  } catch {
    throw new Error('GitHub discovery failed. Check gh auth status, permissions and rate limits.')
  }
}

export async function githubLogin(account?: string, wrapper?: string): Promise<string> {
  const { login } = await github(['user', '--jq', '{login}'], account, wrapper)
  if (typeof login !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(login)
    || (account && login.toLowerCase() !== account.toLowerCase())) {
    throw new Error('GitHub login does not match the selected account.')
  }
  return login
}

export async function isPublicRepository(target: Discovered, wrapper?: string) {
  const repo = await github([`repos/${target.repository}`, '--jq', '{visibility,full_name}'], target.account, wrapper)
  return repo.visibility === 'public' && repo.full_name?.toLowerCase() === target.repository.toLowerCase()
}

export async function discoverGitHub(account: string, wrapper?: string, scope?: string): Promise<Discovered[]> {
  const found: Discovered[] = []
  for (const kind of ['pr', 'issue'] as const) {
    const extra = kind === 'pr'
      ? 'headRefOid commits(last:1){nodes{commit{statusCheckRollup{state}}}}'
      : ''
    const query = `query($endCursor:String) {
      viewer {
        login
        items: ${kind === 'pr' ? 'pullRequests' : 'issues'}(first:50,states:OPEN,after:$endCursor) {
          nodes { number createdAt updatedAt repository { nameWithOwner visibility } ${extra} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }`
    const pages = await github(['graphql', '--paginate', '--slurp', '-f', 'query=' + query], account, wrapper)
    if (!Array.isArray(pages) || !pages.length || pages.at(-1)?.data?.viewer?.items?.pageInfo?.hasNextPage !== false) {
      throw new Error('Incomplete GitHub discovery response.')
    }
    for (const page of pages) {
      const viewer = page?.data?.viewer
      if (page?.errors?.length || viewer?.login?.toLowerCase() !== account.toLowerCase()
        || !Array.isArray(viewer.items?.nodes)) throw new Error('Invalid discovery response or account mismatch.')
      for (const item of viewer.items.nodes) {
        if (item?.repository?.visibility !== 'PUBLIC') continue
        const { nameWithOwner: repository } = item.repository
        if (scope && repository?.toLowerCase() !== scope.toLowerCase()) continue
        if (typeof repository !== 'string' || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository)
          || !Number.isSafeInteger(item.number) || item.number < 1
          || !Date.parse(item.createdAt) || !Date.parse(item.updatedAt)) throw new Error('Invalid GitHub item.')
        const state = item.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state
        const version = [item.updatedAt, item.headRefOid, state].join(':')
        found.push({ account, repository, kind, number: item.number, createdAt: item.createdAt, version })
      }
    }
  }
  return found
}
