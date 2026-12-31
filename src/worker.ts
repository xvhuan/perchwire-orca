import type { OrcaWorkerApi } from 'orca/worker'
import { githubLogin } from './core/discovery.ts'
import { choices, profile, scan, validate } from './listener.ts'
import type { Binding, Status } from './protocol.ts'

let stop: (() => void) | undefined

export default async function activate(orca: OrcaWorkerApi) {
  const saved = await orca.storage.get('listener') as Pick<Status, 'binding' | 'enabled'> | null
  const state: Status = {
    binding: saved?.binding ?? null, enabled: saved?.enabled ?? false,
    checking: false, activity: [], problem: null, checked: '',
  }
  const publish = () => orca.panels.post('listener.changed', state)
  let changing = false
  let closed = false
  let current: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  async function loadFeed(binding: Binding) {
    const feed = await orca.storage.get(profile(binding)) as Pick<Status, 'activity' | 'checked'> | null
    return { activity: feed?.activity ?? [], checked: feed?.checked ?? '' }
  }

  async function check() {
    if (closed || changing || !state.enabled || !state.binding || current) return
    clearTimeout(timer)
    const binding = state.binding
    const controller = new AbortController()
    current = controller
    state.checking = true
    state.problem = null
    publish()
    try {
      const problem = await scan(binding, controller.signal, item => {
        state.activity = [item, ...state.activity].slice(0, 30)
      })
      if (!controller.signal.aborted) {
        state.problem = problem
        state.checked = new Date().toISOString()
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        state.problem = 'github'
        console.warn('Perchwire:', error instanceof Error ? error.message : 'Check failed')
      }
    } finally {
      if (!closed) {
        try {
          await orca.storage.set(profile(binding), { activity: state.activity, checked: state.checked })
        } catch {
          state.problem = 'storage'
        }
        current = undefined
        state.checking = false
        publish()
        if (state.enabled) timer = setTimeout(() => void check(), 120_000)
      }
    }
  }

  if (state.binding) Object.assign(state, await loadFeed(state.binding))
  orca.panels.handle('listener.get', () => state)
  orca.panels.handle('listener.choices', choices)
  orca.panels.handle('listener.start', async input => {
    if (changing || current) return { ...state, problem: 'busy' as const }
    changing = true
    let problem: Status['problem'] = 'github'
    try {
      if (!input?.account || await githubLogin(input.account) !== input.account) return { ...state, problem }
      problem = 'orca'
      const binding = await validate(input)
      problem = 'storage'
      const feed = await loadFeed(binding)
      await orca.storage.set('listener', { binding, enabled: true })
      Object.assign(state, feed, { binding, enabled: true, problem: null })
    } catch {
      return { ...state, problem }
    } finally {
      changing = false
    }
    void check()
    return state
  })
  orca.panels.handle('listener.check', () => {
    void check()
    return state
  })
  orca.panels.handle('listener.pause', async () => {
    if (changing) return { ...state, problem: 'busy' as const }
    changing = true
    try {
      await orca.storage.set('listener', { binding: state.binding, enabled: false })
      clearTimeout(timer)
      current?.abort()
      state.enabled = false
      state.problem = null
      publish()
      return state
    } finally {
      changing = false
    }
  })
  stop = () => {
    closed = true
    clearTimeout(timer)
    current?.abort()
  }
  void check()
}

export function deactivate() {
  stop?.()
}
