import { globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
function permitted(from: string, to: string) {
  const child = join(dirname(from), to)
  if (
    /^apps\/(cli|mcp|web|runner|runner-desktop)\//.test(from) &&
    (/^(pg|pg-boss|drizzle-orm)(\/|$)/.test(to) || /^(apps\/(api|worker)|modules)\//.test(child))
  )
    return false
  const module = /^modules\/([^/]+)\/(.+)$/.exec(child)
  if (module && !from.startsWith(`modules/${module[1]}/`) && module[2] !== 'index.ts') return false
  if (from.startsWith('packages/') && /^(apps|modules)\//.test(child)) return false
  return true
}
assert(!permitted('apps/web/src/app.tsx', 'pg'))
assert(!permitted('modules/automation/test.ts', '../execution/runs.ts'))
assert(permitted('apps/api/index.ts', '../../modules/execution/index.ts'))
for (const file of globSync('{apps,packages,modules}/**/*.{ts,tsx}', { exclude: ['**/node_modules/**', '**/dist/**'] }))
  for (const m of readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g))
    if (!permitted(file, m[1]!)) throw Error(`${file} crossed a module boundary: ${m[1]}`)
console.log('Client and module boundaries checked')
