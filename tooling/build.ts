import { build } from 'esbuild'
await build({
  entryPoints: Object.fromEntries(
    ['api', 'worker', 'cli', 'mcp', 'runner']
      .map((name) => [name, `apps/${name}/index.ts`])
      .concat([
        ['migrate', 'tooling/migrate.ts'],
        ['preflight', 'tooling/preflight.ts'],
        ['bot-upgrade', 'tooling/bot-upgrade.ts'],
        ['backup', 'tooling/backup.ts'],
        ['sdk', 'packages/sdk/index.ts'],
      ]),
  ),
  platform: 'node',
  target: 'node26',
  format: 'esm',
  packages: 'external',
  outdir: 'dist',
  bundle: true,
  logLevel: 'info',
})
