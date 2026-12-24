import { existsSync } from 'node:fs'
import { Pool } from 'pg'
if (existsSync('.env')) process.loadEnvFile('.env')
if (process.env.KOI_UPGRADE_MODE && process.env.KOI_UPGRADE_MODE !== 'preflight')
  throw Error('Unknown KOI_UPGRADE_MODE')
export const frozen = process.env.KOI_UPGRADE_MODE === 'preflight'
export const origin = process.env.APP_URL ?? 'http://127.0.0.1:4311'
export function env(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name}`)
  return value
}
export const pool = new Pool({ connectionString: env('DATABASE_URL'), max: 25 })
export const authConfig = {
  baseURL: origin,
  session: { deferSessionRefresh: frozen },
  secret: env('BETTER_AUTH_SECRET'),
  emailAndPassword: { enabled: true },
  advanced: { database: { generateId: 'uuid' as const } },
}
