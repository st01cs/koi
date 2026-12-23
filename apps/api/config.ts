import { existsSync } from 'node:fs'
import { Pool } from 'pg'
if (existsSync('.env')) process.loadEnvFile('.env')
export const origin = process.env.APP_URL ?? 'http://127.0.0.1:4311'
export function env(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name}`)
  return value
}
export const pool = new Pool({ connectionString: env('DATABASE_URL'), max: 25 })
export const authConfig = {
  baseURL: origin,
  secret: env('BETTER_AUTH_SECRET'),
  emailAndPassword: { enabled: true },
  advanced: { database: { generateId: 'uuid' as const } },
}
