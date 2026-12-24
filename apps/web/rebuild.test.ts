import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { expect, it } from 'vitest'

it('AC-04 keeps lazy chunks for open tabs through rebuilds and leaves the entry intact after a failed build', async () => {
  const root = mkdtempSync(join(tmpdir(), 'koi-rebuild-'))
  const dist = join(root, 'dist')
  const assets = () => readdirSync(join(dist, 'assets')).sort()
  const entry = () => readFileSync(join(dist, 'index.html'), 'utf8')
  async function rebuild(source: string) {
    writeFileSync(join(root, 'Detail.js'), source)
    await build({ root, configFile: 'apps/web/vite.config.ts', logLevel: 'silent' })
  }
  try {
    writeFileSync(join(root, 'index.html'), '<script type="module" src="/main.js"></script>')
    writeFileSync(join(root, 'main.js'), `window.create = () => import('./Detail.js')`)
    await rebuild('export default 1')
    const first = entry()
    const old = assets().map((name) => ({ name, content: readFileSync(join(dist, 'assets', name), 'utf8') }))
    expect(old.some((f) => f.name.startsWith('Detail-'))).toBe(true)
    await rebuild('export default 2')
    const second = entry()
    expect(second).not.toEqual(first)
    await expect(rebuild('export default (')).rejects.toThrow()
    expect(entry()).toEqual(second)
    await rebuild('export default 2')
    await rebuild('export default 3')
    for (const { name, content } of old) {
      expect(assets()).toContain(name)
      expect(readFileSync(join(dist, 'assets', name), 'utf8')).toEqual(content)
    }
    await rebuild('export default 4')
    expect(assets().filter((f) => f.startsWith('Detail-'))).toHaveLength(3)
    expect(assets()).not.toContain(old.find((f) => f.name.startsWith('Detail-'))!.name)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)
