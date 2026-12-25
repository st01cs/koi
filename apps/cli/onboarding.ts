import { createInterface } from 'node:readline'
import { z } from 'zod'
import { projectScope } from '../../packages/operations/onboarding.ts'
import { execute, type Operation, operations } from '../../packages/operations/index.ts'
import { listRunners, resolveRunner, runnerList } from '../../packages/operations/onboarding-catalog.ts'
import { botSchema, type Client, ClientError } from '../../packages/sdk/index.ts'
import { invalid } from './config.ts'

// Commander consumes global flags even after a subcommand. Keep the login profile
// before the command distinct from the discovered engine profile after it.
export function profileArgs(args: string[]) {
  const start = args.findIndex(
    (arg, i) => arg === 'bot' && args[i + 1] === 'agent' && ['add', 'draft'].includes(args[i + 2] ?? ''),
  )
  if (start < 0) return args
  return args.map((arg, i) => (i > start + 2 ? arg.replace(/^--profile(?==|$)/, '--engine-profile') : arg))
}

const bots = z.object({ items: z.array(botSchema.pick({ id: true, username: true })) })
const uuid = z.uuid()
type Input = Record<string, unknown>
const snapshot = z.object({
  devices: runnerList,
  links: z.array(z.object({ runnerId: uuid, state: z.enum(['active', 'draining', 'detached']) })),
})

export async function prepareOnboarding(client: Client, op: Operation, input: Input, interactive: boolean) {
  const { name } = op
  if (name.startsWith('bot ')) {
    if (typeof input.botId !== 'string' || !input.botId)
      invalid('Specify a Bot username or UUID / 请指定 Bot 用户名或 UUID')
    if (!uuid.safeParse(input.botId).success) {
      const username = input.botId.replace(/^@/, '')
      const result = bots.safeParse(await client.get('/bots'))
      if (!result.success) throw new ClientError(502, 'INVALID_RESPONSE', 'Invalid Bot list')
      const bot = result.data.items.find((item) => item.username === username)
      if (!bot) throw new ClientError(404, 'BOT_NOT_FOUND', 'Check the username in bot list / 请检查 Bot 用户名')
      input.botId = bot.id
    }
  }
  const field = name === 'runner update' || name === 'runner grant' || name === 'runner withdraw' ? 'id' : 'runnerId'
  const target = input[field]
  if (name === 'bot agent add') {
    if (!target || !input.profile) {
      if (!interactive) invalid('Specify --runner and --profile / 请指定 Runner 和引擎配置')
      return wizard(client, op, input)
    }
    if (typeof target === 'string' && input.fingerprint === undefined) {
      const runner = resolveRunner(await listRunners(client), target)
      const found = runner.report?.profiles?.filter((item) => item.key === input.profile) ?? []
      if (found.length !== 1)
        throw new ClientError(
          404,
          'PROFILE_NOT_FOUND',
          'Check runner agents or request a new scan / 请检查配置或请求重新扫描',
          { operation: 'runner_agents', runnerId: runner.id },
        )
      input.runnerId = runner.id
      input.fingerprint = found[0]!.fingerprint
      return
    }
  }
  if (name !== 'runner agents' && typeof target === 'string' && !uuid.safeParse(target).success)
    input[field] = resolveRunner(await listRunners(client), target).id
}

async function wizard(client: Client, op: Operation, input: Input) {
  const inspect = operations.find((item) => item.name === 'bot onboarding')!
  const result = snapshot.safeParse(await execute(client, inspect, { botId: input.botId }))
  if (!result.success) throw new ClientError(502, 'INVALID_RESPONSE', 'Invalid Bot onboarding state')
  const links = new Map(result.data.links.map((link) => [link.runnerId, link.state]))
  const runners = result.data.devices
    .filter((r) => !r.revoked)
    .sort((a, b) => Number(links.get(b.id) === 'active') - Number(links.get(a.id) === 'active'))
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  terminal.on('SIGINT', () => terminal.close())
  const lines = terminal[Symbol.asyncIterator]()
  function cancel(): never {
    throw new ClientError(400, 'CANCELLED', 'Cancelled without submitting / 已取消，未提交')
  }
  async function ask(prompt: string) {
    process.stderr.write(prompt + ' ')
    const answer = await lines.next()
    if (answer.done) cancel()
    return answer.value.trim()
  }
  async function choose<T>(label: string, items: T[], describe: (item: T) => string) {
    for (const [i, item] of items.entries()) console.error(`${i + 1}. ${describe(item)}`)
    while (true) {
      const value = await ask(`${label} [1-${items.length}, q]:`)
      if (value.toLowerCase() === 'q') cancel()
      const selection = items[Number(value) - 1]
      if (/^\d+$/.test(value) && selection) return selection
      console.error('Choose a listed number or q / 请输入编号或 q')
    }
  }
  try {
    if (!runners.length) throw new ClientError(404, 'RUNNER_NOT_FOUND', 'Connect a Runner first / 请先连接 Runner')
    const runner =
      typeof input.runnerId === 'string'
        ? resolveRunner(runners, input.runnerId)
        : await choose('Runner', runners, (r) =>
            [
              JSON.stringify(r.name),
              r.id,
              links.get(r.id) ?? 'unlinked',
              r.online === false ? 'offline' : '',
              r.report?.os,
              r.report?.arch,
              `profiles=${r.report?.profiles?.length ?? 0}`,
              r.slots ? `slots=${r.activeRuns ?? 0}/${r.slots}` : '',
            ]
              .filter(Boolean)
              .join(' '),
          )
    const state = links.get(runner.id)
    if (state === 'draining')
      throw new ClientError(409, 'LINK_DRAINING', 'Check bot onboarding before re-linking / 请先检查解除状态')
    if (runner.online === false)
      throw new ClientError(409, 'DEVICE_OFFLINE', 'Reconnect the Runner locally / 请在本机重新连接 Runner')
    const profiles = runner.report?.profiles ?? []
    if (!profiles.length)
      throw new ClientError(404, 'PROFILE_NOT_FOUND', 'Request a scan with runner update --action scan / 请请求扫描', {
        operation: 'runner_update',
        id: runner.id,
        action: 'scan',
      })
    const selected =
      input.profile === undefined
        ? await choose(
            'Profile / 配置',
            profiles,
            (p) => `${p.key} ${JSON.stringify(p.name)} ${p.engine} ${p.auth} ${p.status}`,
          )
        : profiles.find((p) => p.key === input.profile)
    if (!selected || (input.fingerprint !== undefined && input.fingerprint !== selected.fingerprint))
      throw new ClientError(409, 'PROFILE_CHANGED', 'Refresh runner agents and review the profile / 请刷新并核对配置')
    if (selected.status !== 'ready')
      throw new ClientError(
        409,
        'ACCOUNT_UNAVAILABLE',
        'Check the profile locally and request a scan / 请在本机检查配置后重新扫描',
      )
    input.runnerId = runner.id
    input.profile = selected.key
    input.fingerprint = selected.fingerprint
    const { idempotencyKey: _, ...selection } = op.input.parse(input)
    console.error(
      'Review / 核对',
      JSON.stringify(
        {
          runner: runner.name,
          name: `${selected.name} · ${runner.name}`.slice(0, 100),
          makeDefault: 'automatic for the first Agent / 首个 Agent 自动设为默认',
          linkRunner: state !== 'active',
          engine: selected.engine,
          auth: selected.auth,
          model: selected.model ?? 'local',
          policy: 'follow',
          mode: input.repository ? 'worktree' : 'scratch',
          background: false,
          consent: false,
          required:
            input.projectId || (selection.projectScope && projectScope.parse(selection.projectScope).type !== 'none')
              ? ['device', 'account', 'project']
              : ['device', 'account'],
          ...selection,
        },
        null,
        2,
      ),
    )
    if (selection.consent)
      console.error('Explicit consent grants the listed scopes you control / 已指定同意，将批准你有权授予的范围')
    const question =
      state === 'active'
        ? 'Submit or request missing grants? / 提交接入或申请授权？'
        : 'Link Runner and submit or request missing grants? / 关联 Runner 并提交接入或申请授权？'
    if (!/^(y|yes|是)$/i.test(await ask(`${question} [y/N]`))) cancel()
    if (state !== 'active') {
      const link = operations.find((item) => item.name === 'bot runner link')!
      await execute(client, link, { botId: input.botId, runnerId: runner.id })
      console.error('Runner linked / 已关联 Runner')
    }
  } finally {
    terminal.close()
  }
}
