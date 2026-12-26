import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'

const record = z.strictObject({
  step: z.int().min(0).max(6),
  mode: z.enum(['background', 'app', 'check']),
  starts: z.array(z.int()),
  blocked: z.boolean(),
})
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('repair') }),
  z.strictObject({ action: z.literal('step'), step: record.shape.step }),
  z.strictObject({ action: z.literal('configure'), mode: record.shape.mode, login: z.boolean() }),
])
function read(path: string) {
  let fd: number
  try {
    fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || s.size > 8192) throw Error('UNSAFE_FILE')
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}
export function createLifecycle(
  root: string,
  home = homedir(),
  binary = join(dirname(process.execPath), 'runner'),
  now = Date.now,
) {
  const file = join(root, 'lifecycle.json')
  const previous = read(file)
  const state = record.parse(
    previous === null ? { step: 0, mode: 'check', starts: [], blocked: false } : JSON.parse(previous),
  )
  const boot = now()
  state.starts = state.starts.filter((t) => t >= boot - 600000)
  state.blocked ||= state.starts.length >= 5
  state.starts = [...state.starts.slice(-5), boot]
  function save() {
    const temp = `${file}.${randomUUID()}`
    writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  }
  save()
  const login = join(home, 'Library/LaunchAgents/io.koi.runner.development.login.plist')
  const stable =
    root === join(home, '.koi-development') &&
    [join(home, 'Applications') + '/', '/Applications/'].some((dir) => binary.startsWith(dir)) &&
    binary.endsWith('.app/Contents/MacOS/runner')
  const xml = `<plist version="1.0"><dict><key>Label</key><string>io.koi.runner.development.login</string><key>RunAtLoad</key><true/><key>ProgramArguments</key><array><string>${binary.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string><string>--login</string></array></dict></plist>`
  function handle(input: unknown) {
    const command = action.parse(input)
    const installed = stable ? read(login) : null
    if (command.action === 'configure') {
      if (command.login && command.mode === 'app') throw Error('APP_ONLY')
      if (command.login && !stable) throw Error('MOVE_APP')
      if (installed !== null && installed !== xml) throw Error('FOREIGN_ENTRY')
      if (command.login && installed === null) {
        mkdirSync(dirname(login), { recursive: true, mode: 0o700 })
        writeFileSync(login, xml, { flag: 'wx', mode: 0o600 })
      }
      if (!command.login && installed === xml) unlinkSync(login)
      state.mode = command.mode
      state.step = 6
      save()
    } else if (command.action === 'repair') {
      state.starts = [boot]
      state.blocked = false
      state.mode = 'check'
      save()
    } else if (command.action === 'step') {
      if (command.step === 6) throw Error('CONFIRM_REQUIRED')
      state.step = command.step
      save()
    }
    return { step: state.step, mode: state.mode, blocked: state.blocked, stable, login: stable && read(login) === xml }
  }
  return {
    handle,
    step: () => state.step,
    appOnly: () => state.mode === 'app',
    accepting: () => state.step === 6 && state.mode !== 'check' && !state.blocked,
    blocked: () => state.blocked,
    close() {
      state.starts.pop()
      save()
    },
  }
}
