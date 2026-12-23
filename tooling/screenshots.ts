import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'

let directory: string | undefined

export function screenshotPath(name: string) {
  if (!directory) {
    const root = '.audit/screenshots'
    mkdirSync(root, { recursive: true, mode: 0o700 })
    directory = mkdtempSync(join(root, 'run-'))
    console.log('Screenshots:', directory)
  }
  return join(directory, `${name}.png`)
}
