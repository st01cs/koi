import { readFile } from 'node:fs/promises'
export const legacyModules = [
  'apps/api',
  'modules/execution',
  'modules/migration',
  'modules/automation',
  'apps/api/hardening',
  'apps/api/identity',
  'apps/api/documents',
]
export const migrations = [
  ...legacyModules,
  'apps/api/bot-foundation',
  'apps/api/preflight',
  'apps/api/bots',
  'apps/api/bots/home',
  'apps/api/bots/routing',
  'apps/api/bots/delivery',
  'apps/api/bots/dispatch',
  'apps/api/bots/chat',
  'apps/api/bots/memory',
  'apps/api/bots/activity',
  'apps/api/bots/lifecycle',
  'modules/automation/permissions',
  'apps/api/bots/routing/onboarding',
  'apps/api/bots/chat/queue',
  'apps/api/bots/dispatch/authorization',
  'apps/api/bots/routing/scope',
  'apps/api/bots/activity/assignment',
  'apps/api/bots/activity/rework',
  'modules/content',
  'modules/content/attempts',
  'apps/api/bots/chat/visual',
  'modules/content/sections',
  'modules/content/submissions',
  'apps/api/bots/chat/queue/diagnostics',
]

export const legacyFacts = () => readFile('apps/api/preflight/identity-facts.sql', 'utf8')
export async function migrationSql(file: string) {
  const sql = await readFile(file, 'utf8')
  if (file !== 'apps/api/preflight/schema.sql') return sql
  const facts = await legacyFacts()
  return sql.replace('{{identity-facts.sql}}', () => facts)
}
