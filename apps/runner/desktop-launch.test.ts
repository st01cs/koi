import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { answer, discover } from './desktop-runtime-tools.ts'

it.runIf(process.platform === 'darwin' && existsSync('/opt/homebrew/bin/node'))(
  'AC-RUN-08 launches a Node-based diagnostic in the Mac sandbox without inheriting user PATH',
  async () => {
    const root = mkdtempSync('/private/tmp/koi-launch-')
    try {
      vi.stubEnv('HOME', root)
      vi.stubEnv('PATH', root)
      for (const name of ['CODEX_HOME', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_API_KEY'])
        vi.stubEnv(name, undefined)
      vi.stubEnv('CODEX_API_KEY', randomUUID())
      writeFileSync(join(root, 'node'), '#!/bin/sh\nexit 42\n', { mode: 0o700 })
      writeFileSync(
        join(root, 'codex'),
        `#!/usr/bin/env node
let prompt=''
process.stdin.on('data',chunk=>prompt+=chunk)
process.stdin.on('end',()=>{if(prompt.startsWith('Reply with exactly OK.')&&!process.env.PATH.includes(${JSON.stringify(root)}))console.log('OK')})
`,
        { mode: 0o700 },
      )
      const [tool] = await discover(undefined, [root])
      expect(tool?.profile.status).toBe('ready')
      const task = {
        root,
        runId: randomUUID(),
        botId: randomUUID(),
        agentId: randomUUID(),
        mode: 'scratch' as const,
        engine: 'codex' as const,
        profile: tool!.profile.key,
        fingerprint: tool!.profile.fingerprint,
        model: 'local',
        chat: 'synthetic',
        test: true,
      }
      await expect(
        answer(
          tool!,
          task,
          AbortSignal.timeout(4000),
          () => true,
          () => {},
        ),
      ).resolves.toBe('OK')
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  },
)
