import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { type Actor, Client, ClientError, type Pending } from '../../../../packages/sdk/index.ts'
import Ops from '../Ops.tsx'
import { Language } from '../ui.tsx'
import Messages from './Messages.tsx'
import MyWork, { pendingTarget, usePending } from './MyWork.tsx'
import RecoveryHint from './RecoveryHint.tsx'

const actor: Actor = { id: 'self', type: 'human', status: 'active', role: 'member', name: 'Robin', capabilities: [] }
const project = { id: 'a', key: 'A', name: 'Alpha', statuses: [], transitions: {} }
const projects = [project, { ...project, id: 'b', key: 'B', name: 'Beta' }]
const client = new Client({ version: 'v2', workspace: 'local' })
const noop = () => {}
const props = { actor, actors: [actor], client, projects, go: noop, refresh: noop }
const decision: Pending = {
  kind: 'decision',
  id: 'record',
  issueId: 'second',
  projectId: 'b',
  title: 'Decide scope',
  status: 'open',
  actorId: 'requester',
  ownerId: actor.id,
  source: '/records/record/resolve',
  actions: ['resolve'],
  createdAt: '',
}
function Landing() {
  const pending = usePending(client, actor.id)
  return <MyWork {...props} bots={[]} pending={pending} create={noop} newProject={noop} />
}
it('renders cross-project assignments after decisions and keeps projects available without a Bot', () => {
  const cache = new QueryClient()
  const issue = {
    id: 'first',
    key: 'A-1',
    title: 'Align',
    projectId: 'a',
    assigneeId: actor.id,
    assignment: 'accepted',
    status: 'In Progress',
    fields: {},
    blockedBy: [],
  }
  const page = (items: unknown[]) => ({ pages: [{ items, total: items.length }], pageParams: [0] })
  cache.setQueryData(
    ['local', 'self', '/pending'],
    page([{ ...decision, kind: 'assignment', id: 'first', title: 'Accept work' }, decision]),
  )
  cache.setQueryData(
    ['local', 'issues', { assigneeId: 'self' }, 'sort=updatedAt&order=desc'],
    page([issue, { ...issue, id: 'second', key: 'B-1', title: 'Verify', projectId: 'b', blockedBy: ['first'] }]),
  )
  cache.setQueryData(
    ['local', 'issues', { assigneeId: 'bot' }, 'sort=updatedAt&order=desc'],
    page([{ ...issue, title: 'Bot only' }]),
  )
  const html = renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <Language.Provider value="en">
        <Landing />
      </Language.Provider>
    </QueryClientProvider>,
  )
  expect(html).toContain('Decide scope')
  expect(html.indexOf('Decide scope')).toBeLessThan(html.indexOf('Accept work'))
  expect(html).toContain('A-1')
  expect(html).toContain('B-1')
  expect(html).toContain('Blocked')
  expect(html).toContain('guide-project')
  expect(html).toContain('guide-bot')
  expect(html).not.toContain('Bot only')
})

it('opens the actual project and record or the owning Bot panel, never the source as an arbitrary URL', () => {
  expect(pendingTarget(decision)).toEqual({ project: 'b', issue: 'second', record: 'record' })
  for (const [kind, botTab] of Object.entries({
    home: 'home',
    memory: 'memory',
    skill: 'memory',
    tool_request: 'delivery',
  })) {
    expect(pendingTarget({ ...decision, kind, botId: 'bot', source: '//elsewhere' })).toMatchObject({
      view: 'bots',
      bot: 'bot',
      botTab,
      project: 'b',
      issue: '',
    })
  }
})

it('renders the legacy request filters only for v1 and the shared pending queue only for v2', () => {
  const inbox = (version: 'v1' | 'v2') =>
    renderToStaticMarkup(
      <Ops
        {...props}
        client={new Client({ version })}
        page="inbox"
        project={project}
        lang="en"
        issues={[]}
        openIssue={noop}
        pending={<span>Unified</span>}
      />,
    )
  expect(inbox('v1')).toContain('Request type')
  expect(inbox('v1')).not.toContain('Unified')
  expect(inbox('v2')).toContain('Unified')
  expect(inbox('v2')).not.toContain('Request type')
})

it('shows only this actor’s room list with unread and project context', () => {
  const cache = new QueryClient()
  const room = { id: 'topic', topic: 'New scope', projectId: 'b', participantIds: ['self', 'other'], unread: true }
  cache.setQueryData(['local', 'self', '/conversations'], { items: [room], total: 1 })
  cache.setQueryData(['local', 'someone', '/conversations'], { items: [{ ...room, topic: 'Private' }], total: 1 })
  const html = renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <Language.Provider value="en">
        <Messages {...props} />
      </Language.Provider>
    </QueryClientProvider>,
  )
  expect(html).toContain('New scope')
  expect(html).toContain('Unread')
  expect(html).not.toContain('Private')
})

it('suggests login, permission or refresh without printing restricted error details', () => {
  const render = (status: number) =>
    renderToStaticMarkup(
      <Language.Provider value="en">
        <RecoveryHint
          error={new ClientError(status, 'DENIED', 'Unavailable', { target: 'restricted' })}
          refresh={noop}
        />
      </Language.Provider>,
    )
  expect(render(401)).toContain('Sign in')
  expect(render(403)).toContain('Ask an admin')
  expect(render(403)).not.toContain('restricted')
  expect(render(409)).toContain('Refresh and check')
})
