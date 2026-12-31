import {
  atom, Badge, Button, Collapsible, env, Heading, Image, Input, plugin, read, Row,
  Select, Separator, set, Stack, Text, type PanelContext,
} from 'orca'
import type { Choices, Status } from './protocol.ts'

const status = atom<Status | null>(null)
const available = atom<Choices | null>(null)
const selected = atom('')
const inbox = atom('')
const expanded = atom(true)
const busy = atom(false)
const failed = atom(false)
const pick = (zh: string, en: string) => env.locale.startsWith('zh') ? zh : en

async function run(action: () => Promise<void>) {
  if (read(busy)) return
  set(busy, true)
  set(failed, false)
  try {
    await action()
  } catch {
    set(failed, true)
  } finally {
    set(busy, false)
  }
}

function sync() {
  return run(async () => {
    const saved = await plugin.request('listener.get')
    set(status, saved)
    set(expanded, !saved.enabled)
    set(inbox, saved.binding?.inbox ?? '')
    const data = await plugin.request('listener.choices', undefined, { timeoutMs: 55000 })
    set(available, data)
    set(selected, saved.binding?.botId ?? (data.bots.length === 1 ? data.bots[0].id : ''))
  })
}

export function setup(context: PanelContext) {
  context.subscriptions.push(plugin.on('listener.changed', value => set(status, value)))
  void sync()
}

function start() {
  return run(async () => {
    const binding = { account: read(available)?.account ?? '', botId: read(selected), inbox: read(inbox).trim() }
    const result = await plugin.request('listener.start', binding, { timeoutMs: 120000 })
    set(status, result)
    if (!result.problem) set(expanded, false)
  })
}

function command(name: 'listener.pause' | 'listener.check') {
  return run(async () => {
    set(status, await plugin.request(name))
  })
}

function time(iso: string) {
  const stamp = new Date(iso)
  return stamp.toLocaleString(env.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function Panel() {
  const state = read(status)
  const data = read(available)
  const waiting = read(busy)
  const account = data?.account
  const bot = data?.bots.find(item => item.id === read(selected))
  const active = data?.bots.find(item => item.id === state?.binding?.botId)
  const problem = state?.problem
  const errors = {
    github: pick('检查 GitHub 登录和网络连接。', 'Check your GitHub login and connection.'),
    orca: pick('请确认 Bot 可用，收件箱为 Orca 已打开的绝对路径。', 'Check the Bot and enter the absolute path of an open Orca folder.'),
    partial: pick('部分动态未送达，请检查 Bot 和插件日志。', 'Some updates failed. Check the Bot and plugin logs.'),
    storage: pick('无法保存，请检查本机存储。', 'Check available disk space.'),
    busy: pick('正在检查，请稍后再试。', 'Check in progress. Try again shortly.'),
  }
  const labels = {
    comment: pick('评论', 'Comment'), review: pick('PR 评审', 'PR review'), inline: pick('行内评论', 'Inline comment'),
    ci_failure: pick('检查失败', 'Check failed'), merged: pick('已合并', 'Merged'),
    closed: pick('已关闭', 'Closed'), reopened: pick('重新打开', 'Reopened'),
  }
  return (
    <Stack gap="md">
      <Row justify="between" align="center" wrap>
        <Row align="center" gap="sm">
          <Image src="assets/icon.png" alt="" size="xs" rounded />
          <Stack gap="none">
            <Heading>{pick('栖线', 'Perchwire')}</Heading>
            <Text muted size="xs">{account ? 'GitHub @' + account : 'GitHub'}</Text>
          </Stack>
        </Row>
        <Badge tone={problem ? 'warning' : state?.enabled ? 'success' : 'neutral'}>
          {state?.checking ? pick('检查中', 'Checking') : problem ? pick('需要检查', 'Attention') :
            state?.enabled ? pick('监听中', 'Listening') : state?.binding ? pick('已暂停', 'Paused') : pick('未连接', 'Not connected')}
        </Badge>
      </Row>
      {problem && <Text tone="warning">{errors[problem]}</Text>}
      {read(failed) && <Text tone="warning">{pick('无法连接插件，请重试。', 'Plugin unavailable. Retry.')}</Text>}
      {data && !account && <Text>{pick('在终端运行 gh auth login，然后刷新。', 'Run gh auth login, then refresh.')}</Text>}
      {data && !data.bots.length && <Text>{data.unavailable ? pick('无法连接 Orca CLI。', 'Orca CLI is unavailable.') :
        pick('请先在 Bots 中创建或启用一个 Bot。', 'Create or enable a Bot in Bots first.')}</Text>}
      {account && state?.binding && account !== state.binding.account &&
        <Text tone="warning">{pick('已绑定其他账号：', 'Bound to: ')}{state.binding.account}</Text>}
      <Separator />
      <Collapsible title={pick('接收设置', 'Delivery')} description={active?.name}
        open={read(expanded)} onChange={value => set(expanded, value)}>
        <Stack gap="sm">
          <Select label={pick('接收 Bot', 'Bot')} value={bot?.id ?? ''} disabled={waiting || !data?.bots.length}
            placeholder={pick('选择 Bot', 'Choose a Bot')} options={(data?.bots ?? []).map(item => ({
              value: item.id, label: data && data.bots.filter(other => other.name === item.name).length > 1
                ? item.name + ' (' + item.id.slice(-6) + ')' : item.name,
            }))} onChange={value => set(selected, value)} />
          <Input label={pick('Orca 收件箱', 'Orca inbox')} value={read(inbox)} onChange={value => set(inbox, value)} />
          <Text size="xs" muted>{pick('填写已在 Orca 打开的本地目录，无需克隆仓库。', 'Use a local folder open in Orca. No clone needed.')}</Text>
          <Row wrap gap="sm">
            <Button variant="solid" disabled={waiting || state?.checking || !account || !bot || !read(inbox).trim()}
              onPress={start}>{pick('保存并监听', 'Save and listen')}</Button>
            {state?.enabled && <Button variant="outline" disabled={waiting} onPress={() => command('listener.pause')}>
              {pick('暂停监听', 'Pause')}</Button>}
            <Button variant="ghost" disabled={waiting} onPress={sync}>{waiting ? pick('请稍候', 'Working…') : pick('刷新', 'Refresh')}</Button>
          </Row>
        </Stack>
      </Collapsible>
      <Separator />
      <Row justify="between" align="center" wrap>
        <Heading level={3}>{pick('最近动态', 'Recent activity')}</Heading>
        <Button variant="outline" size="sm" disabled={waiting || !state?.enabled || state.checking}
          onPress={() => command('listener.check')}>{pick('立即检查', 'Check now')}</Button>
      </Row>
      {state?.checked && <Text muted size="xs">{pick('上次检查 ', 'Last check ')}{time(state.checked)}</Text>}
      {data && state && !state.checking && !state.activity.length && !problem &&
        <Text muted>{pick('暂无新动态', 'No new activity')}</Text>}
      {state?.activity.map((item, index) => (
        <Stack key={index} gap="xs">
          <Row justify="between" wrap gap="xs"><Text weight="medium">{item.ref}</Text><Text size="xs" muted>{time(item.at)}</Text></Row>
          <Text size="sm" muted>{labels[item.type]}</Text><Separator />
        </Stack>
      ))}
    </Stack>
  )
}
