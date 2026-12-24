import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { Plugin } from 'vite'

// The LAN server reads dist while Vite is building. Never empty the live directory.
export function publishWeb(): Plugin {
  let stage: string | undefined
  return {
    name: 'koi-publish-web',
    apply: 'build',
    config(config) {
      if (config.build?.outDir || config.build?.write === false) return
      stage = resolve(config.root ?? '.', `.koi-web-${randomUUID()}`)
      return { build: { outDir: stage } }
    },
    writeBundle: {
      order: 'post',
      handler() {
        if (stage) publish(stage, join(dirname(stage), 'dist'))
      },
    },
    closeBundle() {
      if (stage) rmSync(stage, { recursive: true, force: true })
    },
  }
}

function files(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort()
}

function publish(stage: string, dist: string) {
  const assets = join(dist, 'assets')
  const history = join(dist, '.vite', 'releases.json')
  mkdirSync(assets, { recursive: true })
  mkdirSync(dirname(history), { recursive: true })
  const current = files(join(stage, 'assets'))
  const existing = files(assets)
  // Adopt pre-upgrade assets once. Repeating an identical build shouldn't age out old tabs.
  const prior: string[][] = existsSync(history) ? JSON.parse(readFileSync(history, 'utf8')) : [existing]
  const releases = [current, ...prior.filter((names) => names.join('\n') !== current.join('\n'))].slice(0, 3)
  for (const file of files(stage)) {
    if (file === 'index.html') continue
    const dest = join(dist, file)
    mkdirSync(dirname(dest), { recursive: true })
    renameSync(join(stage, file), dest)
  }
  writeFileSync(join(stage, 'releases.json'), JSON.stringify(releases))
  renameSync(join(stage, 'releases.json'), history)
  renameSync(join(stage, 'index.html'), join(dist, 'index.html'))
  const keep = new Set(releases.flat())
  for (const file of existing) if (!keep.has(file)) rmSync(join(assets, file), { force: true })
}
