import assert from 'node:assert/strict'
import test from 'node:test'
import { Relay } from '../src/core/relay.ts'
import { profile, validate } from '../src/listener.ts'
import type { Delivery, Snapshot, Watch } from '../src/core/contracts.ts'

test('first pass stays quiet; updates deliver once and closures keep the same thread', async () => {
  const relay = new Relay(':memory:')
  const watch: Watch = { account: 'demo', repository: 'other/project', number: 7, kind: 'pr', route: 'bot' }
  const snapshot: Snapshot = { title: 'Demo', url: 'https://github.com/other/project/pull/7', state: 'open', signals: [] }
  const source = { read: async () => snapshot }
  const received: Delivery[] = []
  const destination = { async send(delivery: Delivery) { received.push(delivery) } }
  const add = (id: string) => snapshot.signals.push({ id, type: 'comment', at: new Date().toISOString(), url: snapshot.url, summary: 'Review' })
  try {
    add('old')
    await relay.poll(watch, source, destination)
    add('new')
    await relay.poll(watch, source, destination)
    await relay.poll(watch, source, destination)
    snapshot.state = 'merged'
    await relay.poll(watch, source, destination)
    assert.deepEqual(received.map(item => item.signal.type), ['comment', 'merged'])
    assert.equal(received[0].signal.id, 'new')
    assert.equal(received[1].sessionKey, received[0].sessionKey)
  } finally {
    relay.close()
  }
})

test('Bot and project changes isolate state, relative paths are refused', async () => {
  const binding = { account: 'demo', botId: 'bot_123456', inbox: '/inbox' }
  assert.notEqual(profile(binding), profile({ ...binding, botId: 'bot_123457' }))
  assert.notEqual(profile(binding), profile({ ...binding, inbox: '/other' }))
  await assert.rejects(validate({ ...binding, inbox: '../bad' }), /Invalid binding/)
})
