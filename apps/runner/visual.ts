import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { textOnlyPrompt } from '../../packages/operations/chat.ts'
import { visualSkill } from '../../packages/operations/visual.ts'
import type { Engine } from './discovery.ts'

export async function visualHint(home: string, engine: Engine, request: string, disabled: string[]) {
  if (textOnlyPrompt(request)) return ''
  const skill = visualSkill(disabled)
  if (!skill.example) return ''
  const hint = `Built-in koi-visualize v${skill.version} is available directly through the response JSON, not a tool. For charts or visual reports include a "content" object alongside "summary". Use only these components and positional arguments: ${JSON.stringify(skill.components)}. Example content (replace with authorized facts): ${JSON.stringify(skill.example)}. Use one assignment per line with a root, unique lowercase-starting names and double-quoted strings. Include a readable summary per visual block. Use only authorized data. Never send or submit separately.`
  if (engine === 'codex' || engine === 'claude') {
    const dir = join(home, engine === 'codex' ? '.agents' : '.claude', 'skills', skill.name)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const body = `---\nname: ${skill.name}\ndescription: Compose accessible koi visual reports (v${skill.version}).\n---\n${hint}\n`
    await writeFile(join(dir, 'SKILL.md'), body, { flag: 'wx', mode: 0o400 })
  }
  return ` ${hint}`
}
