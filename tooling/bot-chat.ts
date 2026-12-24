import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Chat, ChatFeed, ChatPreview } from '../packages/operations/chat.ts'
import {
  type Bot,
  Client,
  type Issue,
  type Me,
  type Page,
  type Project,
  type RecordItem,
} from '../packages/sdk/index.ts'
import { human } from './fixture.ts'

type Receipt = { id: string; cursor: number; version: number; state: string }
const root = '/conversations'
const watch = (client: Client, id: string, after = 0) => client.get<ChatFeed>(`${root}/${id}/messages?after=${after}`)
const open = async (client: Client, participantIds: string[], opts: object = {}) =>
  (await client.post<{ id: string }>(root, { participantIds, ...opts })).id
const send = (client: Client, id: string, body: object, key?: string) =>
  client.post<Receipt>(`${root}/${id}/messages`, body, key)
const change = (client: Client, id: string, m: Receipt, action: string, text?: string) =>
  client.patch<Receipt>(`${root}/${id}/messages/${m.id}`, { version: m.version, action, text })

export async function verify(admin: Client, bot: Bot, self: Client, project: Project) {
  const actor = (await admin.get<Me>('/me')).actor
  const run = randomUUID()
  const projectId = project.id
  const room = await open(admin, [bot.id], { projectId })
  assert.equal(await open(self, [actor.id], { projectId }), room)
  const temp = await open(admin, [bot.id], { temporary: true, topic: 'Short review' })
  assert.notEqual(temp, room)
  const other = await admin.post<Bot>('/bots', { name: 'Peer', username: `peer-${run.slice(0, 8)}`, state: 'active' })
  const { token } = await admin.post<{ token: string }>(`/bots/${other.id}/token`, { days: 1 })
  const peer = new Client({ version: 'v2', token, baseUrl: admin.baseUrl, workspace: admin.workspace! })
  const third = await admin.post<Bot>('/bots', {
    name: 'Observer',
    username: `watch-${run.slice(0, 8)}`,
    state: 'active',
  })
  const bots = await open(self, [other.id, third.id])
  await send(peer, bots, { text: 'Check' })
  assert.deepEqual((await watch(self, bots)).items[0]?.wakeIds, [])
  const guest = await human('Guest')
  const observer = await human('Observer')
  for (const person of [guest, observer]) await admin.post('/members', { email: person.email })
  const { token: guestToken } = await guest.post<{ token: string }>('/tokens', {}, admin.workspace, 'v2')
  const visitor = new Client({ version: 'v2', token: guestToken, baseUrl: admin.baseUrl, workspace: admin.workspace! })
  for (const participants of [[guest.actor.id], [guest.actor.id, observer.actor.id]]) {
    const humans = await open(admin, participants)
    const note = await send(visitor, humans, { text: 'Notes' })
    assert.equal((await watch(admin, humans)).items[0]?.id, note.id)
    await assert.rejects(watch(self, humans), { code: 'CHAT_NOT_FOUND' })
  }
  const privateRoom = await open(self, [other.id])
  await assert.rejects(watch(admin, privateRoom), { code: 'CHAT_NOT_FOUND' })
  await assert.rejects(watch(peer, room), { code: 'CHAT_NOT_FOUND' })
  const group = await open(admin, [bot.id, other.id], { topic: 'Group' })
  const ordinary = await send(admin, group, { text: 'Status' })
  assert.deepEqual((await watch(self, group)).items.at(-1)?.wakeIds, [])
  await send(admin, group, { text: 'Review', mentionIds: [bot.id] })
  assert.deepEqual((await watch(self, group, ordinary.cursor)).items[0]?.wakeIds, [bot.id])
  await assert.rejects(send(self, group, { text: '@bots' }), { code: 'CHAT_SUMMON_DENIED' })
  await assert.rejects(send(self, room, { text: 'Reply', replyTo: ordinary.id }), { code: 'CHAT_THREAD_UNAVAILABLE' })
  const key = randomUUID()
  const source = await send(admin, room, { text: run }, key)
  assert.deepEqual(await send(admin, room, { text: run }, key), source)
  assert.ok(!JSON.stringify(source).includes(run))
  assert.deepEqual((await watch(self, room)).items.at(-1)?.wakeIds, [bot.id])
  const reply = await send(self, room, { replyTo: source.id, stream: true })
  const chunk = await change(self, room, reply, 'append', 'one')
  await assert.rejects(change(self, room, reply, 'append', 'twice'), { code: 'CHAT_STALE' })
  const paused = await change(admin, room, chunk, 'stop')
  await assert.rejects(change(self, room, chunk, 'finish', 'late'), { code: 'CHAT_STALE' })
  const retry = await change(self, room, paused, 'retry')
  const background = await change(self, room, retry, 'background')
  const done = await change(self, room, background, 'finish', 'two')
  const recovered = await watch(admin, room, source.cursor)
  assert.equal(recovered.items.length, 1)
  assert.equal(recovered.items[0]?.text, 'two')
  assert.equal((await watch(admin, room, done.cursor)).items.length, 0)
  const path = `${root}/${room}/convert`
  const title = 'Follow up ' + run.slice(0, 8)
  const drafts = [{ title }, { title: title + ' B' }]
  const payload = { projectId, messageIds: [source.id], drafts }
  await assert.rejects(admin.post(path, { ...payload, messageIds: [reply.id] }), { code: 'CHAT_SHARING_DENIED' })
  const list = () => admin.get<Page<Issue>>(`/issues?projectId=${projectId}`)
  const before = (await list()).total
  const grant = (actorId: string, role: string) => admin.post(`/projects/${projectId}/roles`, { actorId, role })
  const stale = await admin.post<ChatPreview>(path, payload)
  await grant(guest.actor.id, 'none')
  await assert.rejects(admin.post(path, { ...payload, confirmation: stale.confirmation }), {
    code: 'CHAT_CONFIRMATION_STALE',
  })
  const { confirmation } = await admin.post<ChatPreview>(path, payload)
  assert.equal((await list()).total, before)
  await assert.rejects(admin.post(path, { ...payload, drafts: [{ title: 'Changed' }], confirmation }), {
    code: 'CHAT_CONFIRMATION_STALE',
  })
  const confirm = () => admin.post<{ issueIds: string[] }>(path, { ...payload, confirmation })
  const { issueIds } = await confirm()
  assert.equal(issueIds.length, 2)
  await assert.rejects(confirm(), { code: 'CHAT_CONFIRMATION_STALE' })
  assert.equal((await list()).total, before + 2)
  const issueId = issueIds[0]!
  const issue = await admin.get<Issue>('/issues/' + issueId)
  assert.equal(issue.description, '')
  assert.ok((await watch(self, room)).items.find((m) => m.id === source.id)?.issueIds.includes(issueId))
  await change(admin, room, source, 'resolve')
  assert.equal((await admin.get<Issue>('/issues/' + issueId)).status, issue.status)
  const guestRoom = await open(visitor, [bot.id])
  const request = await send(visitor, guestRoom, { text: 'Status?' })
  const context = `${root}/${guestRoom}/messages/${request.id}/context?issueId=${issueId}`
  await assert.rejects(self.get(context), { code: 'CHAT_RECIPIENT_DENIED' })
  await grant(guest.actor.id, 'member')
  assert.equal((await self.get<{ basis: string }>(context)).basis, 'delegated')
  await grant(guest.actor.id, 'none')
  await assert.rejects(self.get(context), { code: 'CHAT_RECIPIENT_DENIED' })
  assert.equal((await self.get<Issue>('/issues/' + issueId)).id, issueId)
  await grant(guest.actor.id, 'member')
  const task = await self.post<RecordItem>(`/issues/${issueId}/decisions`, { question: 'Review?', toId: actor.id })
  const card = await send(self, room, { recordId: task.id })
  await assert.rejects(send(self, privateRoom, { recordId: task.id }), { code: 'CHAT_CARD_DENIED' })
  await admin.post(`${root}/${room}/read`, { cursor: card.cursor })
  assert.equal((await admin.get<Page<Chat>>(root)).items.find((r) => r.id === room)?.unread, false)
  await send(admin, room, { text: 'yes' })
  const pending = async () =>
    (await admin.get<Page<RecordItem>>('/inbox')).items.find((n) => n.data.recordId === task.id)?.data.status
  assert.equal(await pending(), 'open')
  assert.equal((await watch(admin, room)).items.find((m) => m.id === card.id)?.card?.status, 'open')
  const answer = () => admin.post(`/records/${task.id}/resolve`, { answer: 'Confirmed' })
  await answer()
  await assert.rejects(answer(), { code: 'ALREADY_RESOLVED' })
  assert.equal(await pending(), 'resolved')
  assert.equal((await watch(self, room, card.cursor)).items.find((m) => m.id === card.id)?.card?.status, 'resolved')
  const ephemeral = await send(admin, temp, { text: run })
  const preview = await admin.post<ChatPreview>(`${root}/${temp}/convert`, { ...payload, messageIds: [ephemeral.id] })
  const partial = await send(self, temp, { stream: true, replyTo: ephemeral.id, text: 'partial' })
  await assert.rejects(change(self, temp, ephemeral, 'withdraw'), { code: 'CHAT_AUTHOR_REQUIRED' })
  await change(admin, temp, ephemeral, 'withdraw')
  const hidden = await watch(self, temp)
  assert.ok(hidden.items.every((m) => m.text === null))
  assert.equal(hidden.items.find((m) => m.id === partial.id)?.state, 'stopped')
  assert.equal(hidden.items.find((m) => m.id === ephemeral.id)?.state, 'withdrawn')
  await assert.rejects(change(self, temp, partial, 'append', 'late'), { code: 'CHAT_STALE' })
  await assert.rejects(
    admin.post(`${root}/${temp}/convert`, {
      ...payload,
      messageIds: [ephemeral.id],
      confirmation: preview.confirmation,
    }),
    { code: 'CHAT_SOURCE_CHANGED' },
  )
  const rooms = async () => (await self.get<Page<Chat>>(root)).items
  assert.ok((await rooms()).find((r) => r.id === temp)?.temporary)
  await grant(bot.id, 'none')
  try {
    await assert.rejects(watch(self, room), { code: 'CHAT_NOT_FOUND' })
    assert.ok(!(await rooms()).some((r) => r.id === room))
  } finally {
    await grant(bot.id, 'member')
  }
  assert.ok((await watch(self, room)).items.some((m) => m.id === card.id))
}
