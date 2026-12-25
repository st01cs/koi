import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Command, CommanderError } from 'commander'
import { z } from 'zod'
import {
  botCapabilities,
  discover,
  discovery,
  execute,
  failure,
  type Operation,
  operations,
} from '../../packages/operations/index.ts'
import { ClientError, type Issue, product, type Run } from '../../packages/sdk/index.ts'
import { defaultUrl, invalid, type Options, origin, parse, settings, trust } from './config.ts'
import { syncHome } from './home.ts'
import { prepareOnboarding, profileArgs } from './onboarding.ts'

const args = process.argv.slice(2)
const machine = args.includes('--json') || args.includes('--jsonl')
const cli = new Command()
  .name(product.name)
  .description('Public work client / 工作客户端')
  .exitOverride()
  .option('--server <origin>', 'API origin / 服务地址')
  .option('--v2', 'Use Bot API v2 / 使用 Bot API v2')
  .option('--workspace <id>', 'Workspace / 空间')
  .option('--project <id>', 'Default project / 默认项目')
  .option('--profile <name>', 'Login profile / 身份配置')
  .option('--session <name>', 'Local work slot / 会话')
  .option('--lang <zh|en>', 'Language / 语言', process.env.LANG?.startsWith('zh') ? 'zh' : 'en')
  .option('--json', 'JSON result / JSON 结果')
  .option('--jsonl', 'One JSON value per row / 逐行输出')
  .option('--fields <list>', 'Select comma-separated result fields / 选择返回字段')
  .option('--no-color', 'Disable colors / 禁用颜色')
  .option('--non-interactive', 'Never prompt / 无交互')
  .configureOutput({
    writeErr: () => {},
    writeOut: (s) => process.stdout.write(machine ? JSON.stringify({ help: s }) + '\n' : s),
  })
type Global = Options & { nonInteractive?: boolean; json?: boolean; jsonl?: boolean; fields?: string; lang: string }
const opts = () => cli.opts<Global>()
const context = (op?: Operation) => settings(op?.version === 'v2' ? { ...opts(), v2: true } : opts())
function output(value: unknown, label = 'Result / 结果') {
  const { json, jsonl, fields, lang } = opts()
  const select = (row: unknown) =>
    fields && row && typeof row === 'object'
      ? Object.fromEntries(Object.entries(row).filter(([k]) => fields.split(',').includes(k)))
      : row
  const items =
    value && typeof value === 'object' && 'items' in value && Array.isArray(value.items) ? value.items : undefined
  const rows = items?.map(select)
  const result = rows ? { ...(value as object), items: rows } : (select(value) ?? null)
  if (jsonl) {
    for (const row of rows ?? [result]) console.log(JSON.stringify(row))
    return
  }
  if (json) {
    console.log(JSON.stringify(result))
    return
  }
  console.log(label.split(' / ')[lang === 'zh' ? 1 : 0] ?? label)
  console.log(JSON.stringify(result, null, 2))
}
const group = (name: string, parent = cli) =>
  parent.commands.find((command) => command.name() === name) ?? parent.command(name)
cli
  .command('login')
  .description('Verify and save bearer from stdin or API_TOKEN / 登录')
  .option('--stdin', 'Read token from stdin / 从标准输入读取')
  .action(async (options) => {
    const cfg = context()
    const credential = options.stdin ? readFileSync(0, 'utf8').trim() : process.env.API_TOKEN
    if (!options.stdin && cfg.current.baseUrl !== origin(process.env.API_URL ?? defaultUrl))
      invalid('Set API_URL for this token / 请设置 API_URL')
    if (!credential) invalid('Set API_TOKEN or use login --stdin / 请提供凭证')
    output(await cfg.login(credential), 'Signed in / 登录成功')
  })
cli
  .command('logout')
  .description('Remove saved credential / 移除本地凭证')
  .action(() => output(context().logout()))
const upgrade = group('upgrade').description('Read-only Bot upgrade preview / 只读 Bot 升级预览')
upgrade
  .command('check')
  .description('Check legacy identities / 检查旧身份')
  .action(async () => output(await context().client.upgradePlan(), 'Upgrade check / 升级检查'))
upgrade
  .command('plan')
  .requiredOption('--target <model>', 'bot-model')
  .action(async ({ target }) => {
    if (target !== 'bot-model') invalid('Expected --target bot-model / 目标须为 bot-model')
    output(await context().client.upgradePlan(), 'Upgrade preview / 升级预览')
  })
upgrade
  .command('verify')
  .requiredOption('--plan <id>', 'Check plan freshness / 核对计划是否过期')
  .action(async ({ plan }) => output(await context().client.verifyUpgradePlan(plan), 'Plan unchanged / 计划未变'))
group('config')
  .command('show')
  .description('Inspect target without secrets / 查看目标')
  .action(() => output(context().current))
group('config')
  .command('trust')
  .description('Trust current .work.json contents / 信任当前项目配置')
  .action(() => output(trust()))
group('session')
  .command('show')
  .description('Inspect local work / 查看会话')
  .action(() => output(context().session() ?? null))
group('session')
  .command('clear')
  .description('Forget local work only / 清理本地会话')
  .action(() => output(context().clear()))
group('session')
  .command('use <ref>')
  .option('--run-id <id>')
  .description('Switch local work / 切换会话')
  .action(async (ref, options) => {
    const cfg = context()
    const input = z
      .object({
        ref: z.string().regex(/^[\w-]+$/),
        runId: z
          .string()
          .regex(/^[\w-]+$/)
          .optional(),
      })
      .parse({ ref, ...options })
    const item = await cfg.client.get<Issue>(`/issues/${input.ref}`)
    if (input.runId) {
      const run = await cfg.client.get<Run>(`/runs/${input.runId}`)
      if (run.issueId !== item.id) invalid('Run belongs to another issue / 执行不匹配')
    }
    output(cfg.select({ issueId: item.id, runId: input.runId }))
  })
cli
  .command('discover')
  .option('--ref <issue>')
  .option('--operation <name>')
  .description('Discover workflows and inputs / 发现操作及参数')
  .action(async (options) => {
    const { client, current } = context()
    output(await discover(client, discovery.parse({ ...options, projectId: current.project }), 'cli'))
  })
function flag(name: string) {
  return name === 'fields' ? 'custom-fields' : name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
}
function parameter(type: z.ZodType, value: string): unknown {
  if (type instanceof z.ZodOptional || type instanceof z.ZodDefault || type instanceof z.ZodNullable)
    return type instanceof z.ZodNullable && value === 'null' ? null : parameter(type.unwrap() as z.ZodType, value)
  if (
    type instanceof z.ZodNumber ||
    type instanceof z.ZodBoolean ||
    type instanceof z.ZodRecord ||
    type instanceof z.ZodUnknown ||
    type instanceof z.ZodDiscriminatedUnion ||
    type instanceof z.ZodObject
  )
    return parse(value)
  if (type instanceof z.ZodArray) return value.startsWith('[') ? parse(value) : value.split(',')
  return value
}
function register(op: Operation) {
  if (op.audience === 'rest') return
  const onboarding = op.version === 'v2' && /^(bot (onboarding|runner |agent )|runner )/.test(op.name)
  const names = op.name.split(' ')
  const command = names.pop()!
  const parent = names.reduce((parent, name) => group(name, parent), cli)
  const cmd = parent.command(command).description(op.description)
  const targets = op.name === 'comment' ? ['ref'] : op.targets
  for (const target of targets) cmd.argument(`[${target}]`)
  cmd.option('--input <json>', 'Input object or - for stdin / 输入 JSON 或 -')
  for (const name of Object.keys(op.input.shape)) {
    if (['token', 'secret', 'credential', 'pairCode'].includes(name)) continue
    if (name === 'profile') cmd.option('--engine-profile <key>', 'Runner profile (alias --profile) / 引擎配置')
    else if (onboarding && name === 'action' && op.input.shape.action instanceof z.ZodEnum)
      cmd.option('--action <value>', op.input.shape.action.options.join(', '))
    else cmd.option(`--${flag(name)} <value>`, name)
  }
  if (onboarding && ('runnerId' in op.input.shape || 'id' in op.input.shape))
    cmd.option('--runner <name-or-id>', 'Runner name or UUID / Runner 名称或 UUID')
  if (op.name === 'bot agent add') cmd.option('--default', 'Make this the default Agent / 设为默认 Agent')
  if (op.name === 'import preview' || op.name === 'file upload')
    cmd.option('--file <path>', 'Read local file / 读取本地文件')
  if (/^home (pull|status|diff|push)$/.test(op.name))
    cmd.option('--dir <folder>', 'Sync a private local Home / 同步私有本地目录')
  if (op.name === 'events') cmd.option('--follow', 'Poll events as JSONL / 持续监听')
  cmd.action(async (...values: unknown[]) => {
    const { client, current, session, select } = context(op)
    const options = cmd.opts<Record<string, string>>()
    const input = options.input
      ? z.record(z.string(), z.unknown()).parse(parse(options.input === '-' ? readFileSync(0, 'utf8') : options.input))
      : {}
    for (const [name, type] of Object.entries(op.input.shape)) {
      const value = options[name === 'fields' ? 'customFields' : name === 'profile' ? 'engineProfile' : name]
      if (value !== undefined) input[name] = parameter(type as z.ZodType, value)
    }
    if (onboarding && options.runner) {
      const key = 'id' in op.input.shape ? 'id' : 'runnerId'
      if (input[key] !== undefined && input[key] !== options.runner) invalid('Conflicting Runner targets / 目标冲突')
      input[key] = options.runner
    }
    if (onboarding && options.default) {
      if (input.makeDefault === false) invalid('Conflicting default settings / 默认设置冲突')
      input.makeDefault = true
    }
    for (const [index, target] of targets.entries()) {
      const positional = values[index]
      if (positional !== undefined && input[target] !== undefined && positional !== input[target])
        invalid('Conflicting targets / 目标冲突')
      input[target] ??=
        positional ?? (target === 'ref' ? session()?.issueId : target === 'runId' ? session()?.runId : undefined)
    }
    const project = onboarding ? opts().project : current.project
    if ('projectId' in op.input.shape && project && !input.issueId) input.projectId ??= project
    if (op.name === 'import preview') {
      if (options.file) {
        input.csv = readFileSync(options.file, 'utf8')
        input.mode ??= 'csv'
      }
      if (input.mode === 'csv' && !input.csv) invalid('Missing CSV / 缺少 CSV 内容')
    }
    if (
      ((op.name === 'import preview' && input.mode === 'api') || op.name === 'import retry') &&
      process.env.JIRA_TOKEN
    ) {
      if (current.baseUrl !== origin(process.env.API_URL ?? defaultUrl))
        invalid('Set API_URL for this import / 请设置 API_URL')
      input.token = process.env.JIRA_TOKEN
    }
    if (op.name === 'file upload' && options.file) {
      input.name ??= basename(options.file)
      input.content = readFileSync(options.file).toString('base64')
    }
    if (client.version === 'v2' && op.name !== 'capabilities' && op.version !== 'v1') await botCapabilities(client)
    if (onboarding) {
      const interactive =
        !machine &&
        !opts().nonInteractive &&
        !options.input &&
        process.stdin.isTTY &&
        process.stdout.isTTY &&
        process.stderr.isTTY
      await prepareOnboarding(client, op, input, interactive)
    }
    if (options.dir) return output(await syncHome(client, command, options.dir, input))
    if (options.follow) {
      if (!opts().jsonl) invalid('Use events --follow --jsonl / 需要 --jsonl')
      input.after ??= 0
      if (input.offset) invalid('Use --after, not --offset with --follow / 请使用 --after')
      while (true) {
        const { items } = (await execute(client, op, input)) as { items: { seq: string | number }[] }
        if (items.length) {
          const seq = Number(items.at(-1)?.seq)
          if (!Number.isSafeInteger(seq) || seq <= Number(input.after))
            throw new ClientError(502, 'INVALID_CURSOR', 'Expected advancing sequence')
          input.after = seq
          output({ items })
        } else await sleep(2000)
      }
    }
    const result = await execute(client, op, input)
    if (op.name === 'work start') {
      const run = result as Run
      try {
        select({ issueId: run.issueId, runId: run.id })
      } catch {
        // The server already issued the lease. Do not report the start as failed.
        console.error(JSON.stringify({ warning: { code: 'SESSION_NOT_SAVED', runId: run.id } }))
      }
    }
    output(result, op.description)
  })
}
operations.forEach(register)
try {
  cli.hook('preAction', () => {
    if (opts().json && opts().jsonl) invalid('Choose --json or --jsonl / 请仅选一种输出格式')
    if (!['en', 'zh'].includes(opts().lang)) invalid('Choose --lang zh or en')
  })
  await cli.parseAsync(profileArgs(args), { from: 'user' })
} catch (e) {
  if (e instanceof CommanderError && e.exitCode === 0) process.exitCode = 0
  else {
    const { error } = failure(
      e instanceof CommanderError
        ? new ClientError(400, 'USAGE', 'Invalid arguments. See --help / 参数错误，请查看 --help')
        : e instanceof Error && 'code' in e && !(e instanceof ClientError)
          ? new ClientError(400, 'LOCAL_IO', 'Cannot access local file / 无法访问本地文件')
          : e,
    )
    const prefix = opts().lang === 'zh' ? '操作失败' : 'Failed'
    console.error(
      machine ? JSON.stringify({ error }) : `${prefix} [${error.code}] ${error.message} (${error.recovery})`,
    )
    if (!machine && error.next)
      console.error('Next / 下一步', error.next.operation?.replaceAll('_', ' ') ?? error.next.action)
    process.exitCode =
      error.status === 400
        ? 2
        : error.status === 401 || error.status === 403
          ? 3
          : error.status === 409
            ? 4
            : error.retryable
              ? 5
              : 1
  }
}
