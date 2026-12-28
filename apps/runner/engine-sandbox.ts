import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Engine } from './discovery.ts'

const exec = promisify(execFile)
const system = [
  '/usr',
  '/bin',
  '/lib',
  '/lib64',
  '/opt/homebrew',
  '/etc/ssl',
  '/etc/hosts',
  '/etc/resolv.conf',
  '/etc/nsswitch.conf',
]
export function sandbox(
  binary: string,
  args: string[],
  directory: string,
  cwd: string,
  {
    authFile,
    engine,
    script,
    offline,
  }: { script?: string | undefined; offline?: boolean; authFile?: string | undefined; engine?: Engine } = {},
) {
  const checkout = !cwd.startsWith(`${directory}/`)
  const git = join(cwd, '.git')
  const read = [
    binary,
    ...(script ? [script.match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0] ?? script] : []),
    ...(authFile ? [authFile] : []),
  ]
  const write = checkout ? [directory, cwd] : [directory]
  if (process.platform === 'darwin') {
    const subpaths = (paths: string[]) => paths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')
    // Native Codex needs managed preferences at startup and system trust evaluation for HTTPS.
    const codexServices =
      engine === 'codex'
        ? `
      (allow mach-lookup (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.cfprefsd.daemon"))
      (allow mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.trustd.agent"))
      (allow ipc-posix-shm-read-data (ipc-posix-name "apple.cfprefs.${process.getuid!()}v1") (ipc-posix-name "apple.cfprefs.daemonv1"))`
        : ''
    const policy = `(version 1)(deny default)${codexServices}
      (allow process* sysctl-read file-read-metadata ${offline ? '' : 'network-outbound'})
      (allow file-read* (literal "/") ${subpaths([...system, '/System', '/dev', '/private/etc/ssl', '/private/etc/hosts', '/private/etc/resolv.conf', ...read])})
      (allow file-write* (literal "/dev/null"))
      (allow file-read* file-write* ${subpaths(write)})
      ${checkout ? `(deny file-write* ${subpaths([git])})(deny file-write-unlink (literal ${JSON.stringify(cwd)}))` : ''}`
    return { binary: '/usr/bin/sandbox-exec', args: ['-p', policy, binary, ...args] }
  }
  if (process.platform !== 'linux') throw Error('ISOLATION_UNAVAILABLE')
  const bind = (path: string) => ['--ro-bind', path, path]
  return {
    binary: '/usr/bin/bwrap',
    args: [
      '--die-with-parent',
      '--unshare-all',
      ...(offline ? [] : ['--share-net']),
      '--new-session',
      ...system.filter(existsSync).flatMap(bind),
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      ...read.filter((path) => !system.some((dir) => path.startsWith(`${dir}/`))).flatMap(bind),
      ...write.flatMap((path) => ['--bind', path, path]),
      ...(checkout && existsSync(git) ? bind(git) : []),
      '--chdir',
      cwd,
      '--',
      binary,
      ...args,
    ],
  }
}

export async function isolationAvailable() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'koi-isolation-')))
  try {
    const directory = await mkdtemp(join(root, 'test-'))
    await writeFile(join(root, 'outside'), 'private')
    const command = sandbox(
      '/bin/sh',
      ['-c', 'echo ok > ./inside && ! cat ../outside && ! (echo fail > ../outside)'],
      directory,
      directory,
    )
    await exec(command.binary, command.args, { cwd: directory, env: { PATH: '/usr/bin:/bin' }, timeout: 5000 })
    return true
  } catch {
    return false
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}
