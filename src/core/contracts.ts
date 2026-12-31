export type Target = {
  account: string
  repository: string
  kind: 'pr' | 'issue'
  number: number
}

export type Watch = Target & { route: string }

export type Discovery = Pick<Watch, 'account' | 'route'> & { repository?: string }

export type Discovered = Target & { version: string; createdAt: string }

export type Signal = {
  id: string
  type: 'comment' | 'review' | 'inline' | 'ci_failure' | 'merged' | 'closed' | 'reopened'
  at: string
  url: string
  actor?: string
  summary: string
}

export type Snapshot = {
  state: 'open' | 'closed' | 'merged'
  title: string
  url: string
  head?: string
  signals: Signal[]
}

export type Delivery = {
  sessionKey: string
  deliveryId: string
  target: Target
  title: string
  url: string
  head?: string
  signal: Signal
}

export interface Source {
  read(target: Target): Promise<Snapshot>
}

export interface Destination {
  send(delivery: Delivery): Promise<void>
}
