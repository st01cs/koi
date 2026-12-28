import { createRoot } from 'react-dom/client'
import { command, snapshot } from '../../packages/runner-contracts/index.ts'
import { Desktop } from './client/Desktop.tsx'

declare const __RUNNER_VERSION__: string

const {
  d0View,
  __TAURI__: {
    core: { invoke },
  },
} = window as unknown as {
  d0View: string
  __TAURI__: { core: { invoke: <T = unknown>(name: string, args?: object) => Promise<T> } }
}
async function request(method: string, input?: unknown) {
  const result = snapshot.parse(
    await invoke('control', { method: command.parse(method), id: crypto.randomUUID(), input: input ?? null }),
  )
  return { ...result, tools: result.tools ?? [] }
}
createRoot(document.getElementById('root')!).render(
  <Desktop
    version={__RUNNER_VERSION__}
    panel={d0View === 'panel'}
    request={request}
    pick={(directory: boolean) => invoke<string | null>('pick', { directory })}
    offline={() => invoke('offline_report')}
    openWindow={() => void invoke('open_view', { label: 'main' })}
  />,
)
