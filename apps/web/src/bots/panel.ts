import type { ComponentType } from 'react'
import type { Bot, Project } from '../../../../packages/sdk/index.ts'
import type { Scope, useText } from '../ui.tsx'

export type BotPanelProps = Pick<Scope, 'go' | 'actor' | 'actors' | 'client' | 'notify' | 'openIssue' | 'refresh'> & {
  bot: Bot
  project: Project | undefined
  admin: boolean
  canManage: boolean
  t: ReturnType<typeof useText>
}

export type BotPanel = {
  id: string
  order: number
  label: [zh: string, en: string]
  Component: ComponentType<BotPanelProps>
}
