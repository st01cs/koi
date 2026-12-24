import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Client, type Bot } from '../../../../packages/sdk/index.ts'
import { defaults, type Member, workspaceMembers } from '../model.ts'
import { ActorOptions, Language } from '../ui.tsx'
import BotCenter from './BotCenter.tsx'
import { templates } from './identity.ts'

const member: Member = {
  id: 'human',
  type: 'human',
  name: 'Atlas',
  username: 'alice',
  status: 'active',
  capabilities: [],
  role: 'member',
}
const bot: Bot = {
  id: 'bot',
  name: 'Atlas',
  username: 'atlas',
  kind: 'ordinary',
  state: 'active',
  role: 'member',
  maintainerIds: [member.id],
  version: 1,
  description: '',
  template: 'blank',
}
const actor: Member = { ...member, id: bot.id, username: bot.username, type: 'bot' }

it('separates duplicate names by handle and excludes automation and legacy identities from v2 assignees', () => {
  const members = [member, actor, { ...actor, id: 'system' }, { ...actor, id: 'agent', type: 'agent' as const }]
  const people = workspaceMembers(members, [bot, { ...bot, id: 'system', kind: 'automation' }])
  const html = renderToStaticMarkup(<ActorOptions actors={people} />)
  expect(html).toContain('value="human">Atlas · @alice')
  expect(html).toContain('value="bot">Atlas · @atlas · Bot')
  expect(html).not.toContain('value="system"')
  expect(html).not.toContain('value="agent"')
})

it('keeps unavailable Bots visible for existing assignments but disables new selection', () => {
  for (const change of [{ status: 'suspended' }, { role: 'none' }, { role: 'viewer' }]) {
    const html = renderToStaticMarkup(<ActorOptions actors={[{ ...actor, ...change }]} />)
    expect(html).toContain('disabled')
    expect(html).toContain('@atlas')
  }
  expect(renderToStaticMarkup(<ActorOptions actors={[actor]} />)).not.toContain('disabled')
})

it('offers a blank profile and nine distinct templates with editable responsibilities in both languages', () => {
  expect(templates[0][0]).toBe('blank')
  const builtins = templates.slice(1)
  expect(new Set(builtins.map(([key]) => key)).size).toBe(9)
  for (const [, zh, en, descriptionZh, descriptionEn] of builtins) {
    expect(zh && en && descriptionZh && descriptionEn).toBeTruthy()
  }
})

function profile(viewer: Member, selected: Bot, lang: 'zh' | 'en' = 'en') {
  const client = new Client({ workspace: 'local', version: 'v2' })
  const cache = new QueryClient()
  cache.setQueryData(['local', `/bots/${selected.id}`], selected)
  const noop = () => {}
  return renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <Language.Provider value={lang}>
        <BotCenter
          client={client}
          actor={viewer}
          actors={[viewer, actor]}
          loc={{ ...defaults, view: 'bots', bot: selected.id }}
          project={undefined}
          refresh={noop}
          notify={noop}
          create={noop}
          openIssue={noop}
          go={noop}
        />
      </Language.Provider>
    </QueryClientProvider>,
  )
}

it('opens a bilingual profile without a project and separates maintenance from admin controls', () => {
  const admin = { ...member, role: 'admin' }
  const draft = profile(admin, { ...bot, state: 'draft' }, 'zh')
  expect(draft).toContain('草稿')
  expect(draft).toContain('启用')
  expect(draft).not.toContain('指派工作')
  expect(profile(admin, bot)).toContain('Suspend')
  const maintained = profile(member, bot)
  expect(maintained).toContain('Edit')
  expect(maintained).toContain('bot-diagnostics')
  expect(maintained).toContain('bot-recheck')
  expect(profile({ ...member, id: 'other' }, bot)).not.toContain('bot-readiness')
  expect(maintained).not.toContain('Suspend')
  expect(profile({ ...member, id: 'other' }, bot)).not.toContain('bot-edit')
  const automation = profile(admin, { ...bot, kind: 'automation' })
  expect(automation).not.toContain('bot-profile')
  expect(automation).not.toContain('bot-edit')
  expect(automation).not.toContain('bot-disable')
})
