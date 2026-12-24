import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stringify } from 'smol-toml'
import { z } from 'zod'

const variable = z.string().regex(/^(?!KOI_|DEVICE_TOKEN$)[A-Za-z_][A-Za-z0-9_]*$/)

// Validate what Runner consumes. Codex owns the rest of the selected TOML table.
export const selectedProvider = z.object({
  id: z.string().min(1),
  settings: z.looseObject({
    base_url: z
      .string()
      .regex(
        /^(?:https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5})(?:\/[\w./-]*)?$/,
      )
      .refine((value) => URL.canParse(value) && !value.split('/').includes('..')),
    env_key: variable.optional(),
    requires_openai_auth: z.boolean().optional(),
    experimental_bearer_token: z.string().min(1).optional(),
    http_headers: z.record(z.string(), z.string()).optional(),
    env_http_headers: z.record(z.string(), variable).optional(),
  }),
})

// Keep credentials in memory, not in generated TOML, argv or the device inventory.
export function bindProvider({ id, settings }: z.infer<typeof selectedProvider>, env: NodeJS.ProcessEnv) {
  const { experimental_bearer_token, http_headers, env_http_headers, ...options } = settings
  const bindings: NodeJS.ProcessEnv = {}
  const headers: [string, string][] = []
  function header(name: string, value: string | undefined) {
    const alias = `KOI_PROVIDER_HEADER_${headers.length}`
    headers.push([name, alias])
    bindings[alias] = value
  }
  for (const [name, value] of Object.entries(http_headers ?? {})) header(name, value)
  for (const [name, ref] of Object.entries(env_http_headers ?? {})) header(name, env[ref])
  if (headers.length) options.env_http_headers = Object.fromEntries(headers)
  if (experimental_bearer_token) {
    bindings.CODEX_API_KEY = experimental_bearer_token
    options.env_key = 'CODEX_API_KEY'
  } else if (settings.env_key) options.env_key = 'CODEX_API_KEY'
  const native =
    !settings.env_key && (!settings.requires_openai_auth || settings.auth !== undefined || !!experimental_bearer_token)
  // Keep the 1.1.3 identity for unchanged providers. Bind new fields and referenced values to consent.
  const { name, base_url, ...rest } = settings
  const identity = { id, settings: { name, base_url, wire_api: 'responses', requires_openai_auth: false, ...rest } }
  const secrets = Object.values(bindings).filter((value): value is string => !!value)
  for (const value of [...secrets]) if (/^Bearer /i.test(value)) secrets.push(value.slice(7))
  return { id, settings, options, bindings, native, identity, secrets }
}
export type CodexProvider = ReturnType<typeof bindProvider>

export async function installProvider(home: string, { id, options }: CodexProvider) {
  const dir = join(home, '.codex')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const config = stringify({ model_provider: id, model_providers: { [id]: options } })
  await writeFile(join(dir, 'config.toml'), config, { mode: 0o600, flag: 'wx' })
  return dir
}
