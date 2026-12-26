import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isolated } from './offline.ts'

it.runIf(process.platform === 'darwin')(
  'AC-SD-01 offline verifier blocks the stable listener but can use the checkout',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'candidate-')))
    let hits = 0
    const stable = createServer((_, response) => {
      hits++
      response.end('control')
    })
    const allowed = createServer((_, response) => response.end('approved'))
    try {
      stable.listen(0, '127.0.0.1')
      await once(stable, 'listening')
      const address = stable.address()
      if (!address || typeof address === 'string') throw Error('NO_LISTENER')
      const url = 'http://127.0.0.1:' + address.port
      const control = async () =>
        expect(await (await fetch(url, { signal: AbortSignal.timeout(2000) })).text()).toBe('control')
      const tree = await mkdtemp(join(root, 'work-'))
      await writeFile(join(root, 'outside'), 'private')
      await control()
      const run = await isolated(tree, '/bin/sh', [
        '-c',
        `
 set -eu
 echo good > tick
 if cat ../outside || echo bad > ../outside; then exit 90; fi
 /usr/bin/curl -q --noproxy '*' --max-time 2 --silent --fail "${url}" || exit $?
 exit 91
 `,
      ])
      allowed.listen(0, '127.0.0.1')
      await once(allowed, 'listening')
      const candidate = allowed.address()
      if (!candidate || typeof candidate === 'string') throw Error('NO_LISTENER')
      const permitted = await isolated(
        tree,
        '/bin/sh',
        [
          '-c',
          `set -eu
          get() { /usr/bin/curl -q --noproxy '*' --max-time 2 --silent --fail "$1"; }
          [ "$(get http://127.0.0.1:${candidate.port})" = approved ]
          get "${url}" || exit $?
          exit 91
        `,
        ],
        { candidatePort: candidate.port },
      )
      expect(permitted.exit).toBe(7)
      await control()
      expect(run.exit).toBe(7)
      expect(hits).toBe(2)
      expect(await readFile(join(tree, 'tick'), 'utf8')).toBe('good\n')
      expect(await readFile(join(root, 'outside'), 'utf8')).toBe('private')
    } finally {
      stable.close()
      allowed.close()
      await rm(root, { recursive: true, force: true })
    }
  },
)

it.runIf(process.platform === 'darwin')(
  'AC-SD-02 timeout interrupts the local check instead of accepting an incomplete result',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'candidate-')))
    try {
      const result = await isolated(root, '/bin/sh', ['-c', 'echo began > started; sleep 20; echo late >> started'], {
        timeout: 800,
      })
      expect(result).toEqual({ exit: null, signal: 'SIGKILL' })
      expect(await readFile(join(root, 'started'), 'utf8')).toBe('began\n')
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  },
)
