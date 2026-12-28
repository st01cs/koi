// Local GUI only. Paths and account associations are not part of a device report.
export type CatalogItem = {
  path: string
  name: string
  fingerprint: string
  runtime?: string | undefined
  runtimeFingerprint?: string | undefined
  state: 'failed' | 'ready' | 'missing' | 'changed' | 'missingRuntime' | 'unsupportedRuntime'
  manual: boolean
  preferred: boolean
  version?: string | undefined
  agents: string[]
}
export type Catalog = {
  directories: string[]
  items: CatalogItem[]
  accounts: Array<{ id: string; name: string; engine: string; path?: string | undefined }>
  problem?: string | undefined
}
