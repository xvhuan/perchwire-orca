import type { Signal } from './core/contracts.ts'

export type Binding = { account: string; botId: string; inbox: string }
export type Activity = { ref: string; type: Signal['type']; at: string }
export type Status = {
  binding: Binding | null
  enabled: boolean
  checking: boolean
  activity: Activity[]
  problem: 'github' | 'orca' | 'partial' | 'storage' | 'busy' | null
  checked: string
}
export type Choices = { account: string; bots: { id: string; name: string }[]; unavailable: boolean }

declare module 'orca' {
  interface PluginRequests {
    'listener.get': { output: Status }
    'listener.choices': { output: Choices }
    'listener.start': { input: Binding; output: Status }
    'listener.pause': { output: Status }
    'listener.check': { output: Status }
  }
  interface PluginPanelEvents {
    'listener.changed': Status
  }
}
