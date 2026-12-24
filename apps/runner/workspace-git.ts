import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const exec = promisify(execFile)
export async function git(cwd: string, ...args: string[]) {
  return invoke(cwd, 'file', args)
}
export function cloneSource(cwd: string, source: string, destination: string) {
  return invoke(cwd, isAbsolute(source) ? 'file' : 'https', [
    '-c',
    'http.followRedirects=false',
    '-c',
    'credential.helper=',
    'clone',
    '--bare',
    '--no-local',
    '--',
    source,
    destination,
  ])
}
async function invoke(cwd: string, protocol: 'file' | 'https', args: string[]) {
  return (
    await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      env: {
        PATH: '/usr/bin:/bin',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: protocol,
        HOME: '/var/empty',
        GIT_OPTIONAL_LOCKS: '0',
      },
      timeout: 60000,
    })
  ).stdout.trim()
}

async function snapshotFile(source: string, cwd: string, path: string) {
  const parts = path.split('/')
  if (
    isAbsolute(path) ||
    parts.some((p) => !p || p === '.' || p === '..' || p.toLowerCase() === '.git' || p.includes('\\'))
  )
    throw Error('INVALID_SNAPSHOT')
  const name = parts.pop()!
  for (const part of parts) {
    source = join(source, part)
    cwd = join(cwd, part)
    if (!(await lstat(source)).isDirectory()) throw Error('INVALID_SNAPSHOT')
    await mkdir(cwd, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await lstat(cwd)).isDirectory()) throw Error('INVALID_SNAPSHOT')
  }
  const file = join(source, name),
    dest = join(cwd, name)
  const st = await lstat(file)
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.()) throw Error('INVALID_SNAPSHOT')
  await rm(dest, { force: true })
  await copyFile(file, dest, constants.COPYFILE_EXCL)
}

export async function worktree(
  repository: string,
  root: string,
  runId: string,
  baseline = 'HEAD',
  snapshot: string[] = [],
) {
  z.uuid().parse(runId)
  if (!/^[a-zA-Z0-9][\w./-]{0,255}$/.test(baseline) || baseline.includes('..')) throw Error('INVALID_BASELINE')
  const source = await realpath(repository)
  await mkdir(root, { mode: 0o700, recursive: true })
  const directory = await mkdtemp(join(root, `${runId}-`))
  const gitDir = join(directory, 'base.git'),
    cwd = join(directory, 'work'),
    branch = `runner/${runId}`
  try {
    // Never share hooks, remotes, objects or refs with the source checkout.
    await git(directory, 'clone', '--bare', '--no-local', '--', source, gitDir)
    await git(gitDir, 'remote', 'remove', 'origin')
    const base = await git(gitDir, 'rev-parse', '--verify', '--end-of-options', `${baseline}^{commit}`)
    await git(gitDir, 'worktree', 'add', '-b', branch, cwd, base)
    for (const path of snapshot) await snapshotFile(source, cwd, path)
    return { directory, cwd, base, branch }
  } catch (error) {
    await rm(directory, { force: true, recursive: true })
    if (error instanceof Error && error.message === 'INVALID_SNAPSHOT') throw error
    throw Error('WORKTREE_FAILED')
  }
}
