import { idempotencyKey } from '../idempotency.ts'
import { useRef, useState } from 'react'
import type { Bot } from '../../../../packages/sdk/index.ts'
import { actorLabel, Modal, Notice, useText } from '../ui.tsx'
import { roles, templates, useIdentityAction } from './identity.ts'
import type { BotPanelProps } from './panel.ts'

type Props = Pick<BotPanelProps, 'client' | 'actor' | 'actors' | 'admin' | 'refresh'> & {
  close: () => void
  saved: (bot: Bot) => void
} & ({ bot: Bot; sources?: never } | { bot?: never; sources: Bot[] })

export function BotForm({ bot, sources, client, actor, actors, admin, close, saved, refresh }: Props) {
  const t = useText()
  const action = useIdentityAction()
  const [template, setTemplate] = useState('blank')
  const [description, describe] = useState(bot?.description ?? '')
  const pending = useRef<{ input: string; key: string } | null>(null)
  const maintainerIds = new Set(bot?.maintainerIds ?? [actor.id])
  const candidates = actors.filter(
    (a) =>
      a.type === 'human' &&
      ((a.status === 'active' && ['member', 'admin', 'owner'].includes(a.role)) || maintainerIds.has(a.id)),
  )
  function save(form: FormData) {
    const profile = {
      name: String(form.get('name')).trim(),
      username: String(form.get('username')).trim(),
      description,
      ...(admin && { maintainerIds: form.getAll('maintainer') }),
    }
    const body = bot
      ? {
          ...profile,
          version: bot.version,
          ...(form.has('role') && form.get('role') !== bot.role && { role: form.get('role') }),
        }
      : {
          ...profile,
          state: form.get('state'),
          ...(template === 'clone' ? { cloneFrom: form.get('cloneFrom') } : { template }),
        }
    void action.run(async () => {
      const input = JSON.stringify(body)
      if (pending.current?.input !== input) pending.current = { input, key: idempotencyKey() }
      try {
        const result = await client.request<Bot>(
          bot ? 'PATCH' : 'POST',
          bot ? `/bots/${bot.id}` : '/bots',
          body,
          pending.current.key,
        )
        saved(result)
      } finally {
        refresh()
      }
    })
  }
  return (
    <Modal
      id="bot-dialog"
      kind="b-dialog"
      title={bot ? t('编辑 Bot', 'Edit Bot') : t('新建 Bot', 'New Bot')}
      close={() => !action.busy && close()}
    >
      <form
        className="w-stack"
        onSubmit={(e) => {
          e.preventDefault()
          save(new FormData(e.currentTarget))
        }}
      >
        <div className="b-fields">
          <label>
            {t('显示名称', 'Display name')}
            <input
              name="name"
              data-testid="bot-name"
              defaultValue={bot?.name}
              autoFocus
              required
              maxLength={140}
              placeholder="Atlas"
            />
          </label>
          <label>
            {t('用户名', 'Username')}
            <span className="b-username">
              @
              <input
                name="username"
                data-testid="bot-username"
                autoCapitalize="none"
                autoCorrect="off"
                defaultValue={bot?.username}
                required
                pattern="[a-zA-Z0-9_\-]{2,32}"
                title={t('2 到 32 位英文字母、数字、下划线或连字符', '2 to 32 letters, digits, underscores or hyphens')}
                placeholder="atlas"
              />
            </span>
          </label>
        </div>
        {!bot && (
          <>
            <div className="b-fields">
              <label>
                {t('模板', 'Template')}
                <select
                  data-testid="bot-template"
                  value={template}
                  onChange={(e) => {
                    const next = e.target.value
                    const suggestion = (id: string) => {
                      const entry = templates.find(([key]) => key === id)
                      return entry ? t(entry[3], entry[4]) : ''
                    }
                    if (!description || description === suggestion(template)) describe(suggestion(next))
                    setTemplate(next)
                  }}
                >
                  {templates.map(([key, zh, en]) => (
                    <option key={key} value={key}>
                      {t(zh, en)}
                    </option>
                  ))}
                  {!!sources.length && <option value="clone">{t('克隆现有 Bot', 'Clone a Bot')}</option>}
                </select>
              </label>
              <label>
                {t('初始状态', 'Initial state')}
                <select name="state" data-testid="bot-state" defaultValue="draft">
                  <option value="draft">{t('保存草稿', 'Save as draft')}</option>
                  <option value="active">{t('立即启用', 'Enable now')}</option>
                </select>
              </label>
            </div>
            {template === 'clone' && (
              <label>
                {t('来源 Bot', 'Source Bot')}
                <select
                  data-testid="bot-clone-from"
                  required
                  name="cloneFrom"
                  defaultValue=""
                  onChange={(e) => describe(sources.find((b) => b.id === e.target.value)?.description ?? '')}
                >
                  <option value="">{t('选择 Bot', 'Choose a Bot')}</option>
                  {sources.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · @{b.username}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        <label>
          {t('职责描述', 'Responsibilities')}
          <textarea
            data-testid="bot-description"
            value={description}
            onChange={(e) => describe(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder={t('这个 Bot 负责什么？', 'What will this Bot do?')}
          />
        </label>
        {admin && (
          <>
            {bot && (
              <label>
                {t('空间角色', 'Workspace role')}
                <select data-testid="bot-role" defaultValue={bot.role} name="role">
                  {Object.entries(roles).map(([role, label]) => (
                    <option key={role} value={role}>
                      {t(...label)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <fieldset className="b-maintainers">
              <legend>{t('维护者', 'Maintainers')}</legend>
              {candidates.map((a) => (
                <label key={a.id} className="w-row">
                  <input
                    type="checkbox"
                    data-testid={`bot-maintainer-${a.id}`}
                    name="maintainer"
                    value={a.id}
                    defaultChecked={maintainerIds.has(a.id)}
                  />
                  {actorLabel(a)}
                </label>
              ))}
            </fieldset>
            <p className="w-small">
              {t(
                '至少保留一名维护者。维护权限不授予项目访问权。',
                'Keep at least one maintainer. Maintenance does not grant project access.',
              )}
            </p>
          </>
        )}
        {!bot && (
          <p className="w-small">
            {t(
              '启用后可以指派工作。创建 Bot 不会启动模型或复制凭证。',
              'Enable this Bot to assign work. Creation does not start a model or copy credentials.',
            )}
          </p>
        )}
        <Notice error={action.error} />
        <div className="w-row">
          <span className="w-grow" />
          <button type="button" className="w-btn flat" data-testid="bot-cancel" disabled={action.busy} onClick={close}>
            {t('取消', 'Cancel')}
          </button>
          <button type="submit" className="w-btn primary" data-testid="bot-submit" disabled={action.busy}>
            {bot ? t('保存更改', 'Save changes') : t('创建 Bot', 'Create Bot')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
