import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Binding, Status } from './protocol.ts'

const empty: Status = {
  binding: null, enabled: false, checking: false, activity: [], problem: null, checked: '',
}

test('choose the Bot by id, bind, receive an activity and pause', async () => {
  let binding: Binding | null = null
  const host = mockHost({ requests: {
    'listener.get': () => empty,
    'listener.choices': () => ({
      account: 'demo', unavailable: false,
      bots: [{ id: 'bot_123456', name: '阿栖' }, { id: 'bot_998877', name: '阿栖' }],
    }),
    'listener.start': input => {
      binding = input
      return { ...empty, binding, enabled: true }
    },
    'listener.pause': () => ({ ...empty, binding }),
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  await view.select({ label: '接收 Bot' }, 'bot_998877')
  await view.type({ label: 'Orca 收件箱' }, '/home/demo/inbox')
  await view.press({ text: '保存并监听' })
  assert.deepEqual(binding, { account: 'demo', botId: 'bot_998877', inbox: '/home/demo/inbox' })
  assert.ok(view.find({ text: '监听中' }))
  assert.equal(view.find({ label: 'Orca 收件箱' }), null)
  await view.post('listener.changed', { ...empty, enabled: true, binding,
    activity: [{ ref: 'demo/app #5', type: 'review', at: '2026-07-01T12:00:00Z' }] })
  assert.ok(view.find({ text: 'demo/app #5' }))
  await view.toggle({ type: 'Collapsible' })
  await view.press({ text: '暂停监听' })
  assert.ok(view.find({ text: '已暂停' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('an unavailable account or Bot cannot start a listener', async () => {
  const view = await mount(panel, { locale: 'en', host: mockHost({ requests: {
    'listener.get': () => empty,
    'listener.choices': () => ({ account: '', bots: [], unavailable: false }),
  } }) })
  assert.ok(view.find({ text: /gh auth login/ }))
  assert.ok(view.find({ text: 'Save and listen' })?.disabled)
  await view.unmount()
})
