import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Catalog, CatalogItem } from '../../packages/runner-contracts/tools.ts'
import type { Accounts } from './desktop-accounts.ts'
import { sandbox } from './engine-sandbox.ts'
import { read, save } from './local.ts'
import { scanTools, searchDirectories, type ToolPin, withToolConfiguration, revalidateRuntime } from './tool-catalog.ts'

const pathSchema = z
  .string()
  .max(1024)
  .refine((p) => isAbsolute(p) && [...p].every((c) => c.charCodeAt(0) >= 32))
  .transform(normalize)
const paths = z.array(pathSchema).max(64)
const mapping = z.record(z.string(), pathSchema)
const config = z.object({
  files: paths,
  dirs: paths,
  hidden: paths,
  bindings: mapping,
  defaults: mapping,
  overrides: mapping,
  pins: z
    .array(
      z.object({
        path: pathSchema,
        name: z.string(),
        fingerprint: z.string(),
        version: z.string().optional(),
        failed: z.boolean().optional(),
      }),
    )
    .max(64),
})
const cmd = z.object({
  action: z.enum([
    'catalog',
    'addTool',
    'removeTool',
    'preferTool',
    'bindTool',
    'setRuntime',
    'checkTool',
    'repairTool',
  ]),
  path: pathSchema.or(z.literal('')).optional(),
  id: z.string().optional(),
  fingerprint: z.string().optional(),
  replacement: pathSchema.optional(),
  runtime: pathSchema.or(z.literal('')).optional(),
})
async function probe(pin: ToolPin) {
  return withToolConfiguration(pin, async (binary, env) => {
    const home = await realpath(env.HOME!)
    const node = await revalidateRuntime(pin)
    const command = sandbox(node ?? binary, node ? [binary, '--version'] : ['--version'], home, home, {
      script: node ? binary : undefined,
      offline: true,
    })
    const { stdout } = await promisify(execFile)(command.binary, command.args, {
      cwd: home,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin' },
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 8192,
    })
    return stdout.match(/\b\d{1,5}\.\d{1,5}\.\d{1,5}\b/)?.[0]
  })
}
export function desktopCatalog(
  root: string,
  locations?: readonly string[],
  accounts?: Accounts,
  agents: (path: string) => string[] = () => [],
) {
  const file = join(root, 'desktop-tools.json')
  async function processCommand(input: unknown, busy = false) {
    const parsed = cmd.safeParse(input)
    const {
      action,
      path = '',
      id = '',
      fingerprint,
      replacement,
      runtime,
    } = parsed.data ?? { action: 'catalog' as const }
    const c =
      (await read(file, config)) ??
      config.parse({ files: [], dirs: [], hidden: [], bindings: {}, defaults: {}, overrides: {}, pins: [] })
    const before = JSON.stringify(c)
    const saved = accounts?.list() ?? []
    for (const key of Object.keys(c.bindings)) if (!saved.some((a) => a.id === key)) delete c.bindings[key]
    async function scan() {
      const pins = await scanTools(
        [...c.files, ...c.dirs, ...(locations ?? searchDirectories())],
        new Map(Object.entries(c.overrides)),
      )
      const current = new Map<string, ToolPin>()
      for (const pin of pins) {
        if (c.hidden.includes(pin.path) || !pathSchema.safeParse(pin.path).success) continue
        if (!c.pins.some((p) => p.path === pin.path)) {
          if (c.pins.length >= 64) continue
          c.pins.push({ name: pin.name, path: pin.path, fingerprint: pin.fingerprint })
        }
        current.set(pin.path, pin)
      }
      return current
    }
    let current = await scan()
    const old = c.pins.find((p) => p.path === path)
    const pin = current.get(path)
    async function change() {
      if (!parsed.success) return 'invalid'
      if (action === 'catalog') return
      if (busy) return 'busy'
      if (action === 'bindTool') {
        const account = saved.find((a) => a.id === id)
        if (!account) return 'invalid'
        if (!path) delete c.bindings[id]
        else if (
          !old?.failed &&
          pin &&
          pin.name === account.engine &&
          !pin.problem &&
          pin.fingerprint === old?.fingerprint
        )
          c.bindings[id] = path
        else return 'changed'
        return
      }
      if (!path) return 'invalid'
      if (action === 'addTool') {
        const directory = await stat(path).then(
          (s) => s.isDirectory(),
          () => false,
        )
        if (!directory && !(await scanTools([path])).length) return 'invalid'
        const list = directory ? c.dirs : c.files
        if (c.pins.length >= 64 || list.length >= 64) return 'limit'
        if (!list.includes(path)) list.unshift(path)
        c.hidden = c.hidden.filter((p) => p !== path && (!directory || dirname(p) !== path))
        current = await scan()
        return
      }
      if (action === 'removeTool') {
        const directory = c.dirs.includes(path)
        if (!directory && !old) return 'invalid'
        const removed = c.pins.filter((p) =>
          directory ? dirname(p.path) === path && !c.files.includes(p.path) : p.path === path,
        )
        if (!directory && c.hidden.length >= 64) return 'limit'
        if (!directory) c.hidden.push(path)
        c.files = c.files.filter((p) => p !== path)
        c.dirs = c.dirs.filter((p) => p !== path)
        for (const p of removed) {
          if (c.defaults[p.name] === p.path) delete c.defaults[p.name]
          for (const id of Object.keys(c.bindings)) if (c.bindings[id] === p.path) delete c.bindings[id]
          delete c.overrides[p.path]
          current.delete(p.path)
        }
        c.pins = c.pins.filter((p) => !removed.includes(p))
        return
      }
      if (!old || fingerprint !== (pin ?? old).fingerprint) return 'changed'
      if (action === 'repairTool' || action === 'setRuntime') {
        if (
          action === 'setRuntime' &&
          (!pin || (!pin.problem && pin.fingerprint !== old.fingerprint) || runtime === undefined)
        )
          return 'changed'
        const target = action === 'repairTool' ? replacement : path
        if (!target) return 'invalid'
        const override = action === 'setRuntime' ? runtime : c.overrides[path]
        const [next] = await scanTools([target], new Map(override ? [[target, override]] : []))
        if (!next || next.path !== target || next.name !== old.name) return 'invalid'
        if (next.problem || (runtime && !next.runtime)) return 'missingRuntime'
        if (action === 'repairTool' && path === target && next.fingerprint !== fingerprint) return 'changed'
        if (target !== path) {
          if (c.files.length >= 64 || c.hidden.length >= 64) return 'limit'
          c.files = [target, ...c.files.filter((p) => p !== path && p !== target)]
          c.hidden = [path, ...c.hidden.filter((p) => p !== target)]
          c.pins = c.pins.filter((p) => p.path !== target)
          for (const map of [c.defaults, c.bindings])
            for (const key of Object.keys(map)) if (map[key] === path) map[key] = target
        }
        delete c.overrides[path]
        if (override) c.overrides[target] = override
        else delete c.overrides[target]
        old.path = target
        old.fingerprint = next.fingerprint
        delete old.failed
        delete old.version
        current.delete(path)
        current.set(target, next)
        return
      }
      if (!pin || pin.fingerprint !== old.fingerprint) return 'changed'
      if (pin.problem) return 'missingRuntime'
      if (action === 'preferTool') {
        if (old.failed) return 'incompatible'
        c.defaults[pin.name] = path
        return
      }
      try {
        old.failed = true
        delete old.version
        const version = await probe(pin)
        if (!version) return 'incompatible'
        delete old.failed
        old.version = version
      } catch (e) {
        return e instanceof Error && e.message === 'TOOL_CHANGED' ? 'changed' : 'startup'
      }
    }
    const problem = await change()
    if (before !== JSON.stringify(c)) await save(file, config.parse(c))
    const ready: ToolPin[] = []
    const items = c.pins.map((p): CatalogItem => {
      const active = current.get(p.path)
      const state = !active
        ? 'missing'
        : (active.problem ?? (active.fingerprint === p.fingerprint ? (p.failed ? 'failed' : 'ready') : 'changed'))
      if (active && state === 'ready') ready.push(active)
      return {
        ...p,
        ...active,
        state,
        version: state === 'ready' ? p.version : undefined,
        manual: c.files.includes(p.path),
        preferred: c.defaults[p.name] === p.path,
        agents: agents(p.path),
      }
    })
    const catalog: Catalog = {
      directories: c.dirs,
      items,
      accounts: saved.map(({ name, id, engine }) => ({ name, id, engine, path: c.bindings[id] })),
      problem,
    }
    return { catalog, ready, bindings: c.bindings, defaults: c.defaults }
  }
  let queue = Promise.resolve()
  return (input: unknown = { action: 'catalog' }, busy = false) => {
    const next = queue.then(() => processCommand(input, busy))
    queue = next.then(
      () => {},
      () => {},
    )
    return next
  }
}
