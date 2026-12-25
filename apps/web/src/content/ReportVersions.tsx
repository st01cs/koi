import type { ChatMessage } from '../../../../packages/operations/chat.ts'
import { useText } from '../ui.tsx'

export function ReportVersions({ message, items }: { message: ChatMessage; items: ChatMessage[] }) {
  const t = useText()
  if (message.state !== 'complete' || !message.content) return null
  const related = items.filter(
    (m) =>
      m.state === 'complete' && m.content && (m.id === message.previousReportId || m.previousReportId === message.id),
  )
  if (!related.length) return null
  return (
    <nav className="w-row wrap" aria-label={t('报告版本', 'Report versions')}>
      {related.map((m) => (
        <button
          type="button"
          className="w-btn flat"
          key={m.id}
          onClick={(event) => {
            const target = event.currentTarget
              .closest('[data-testid="messages-feed"],[data-testid="chat-messages"]')
              ?.querySelector<HTMLElement>(`[data-message-id="${m.id}"]`)
            target?.focus({ preventScroll: true })
            target?.scrollIntoView({ block: 'center' })
          }}
        >
          {message.previousReportId === m.id ? t('上一版', 'Previous') : t('后续版本', 'Later version')} #{m.position}
        </button>
      ))}
    </nav>
  )
}
