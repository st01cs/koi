import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { product } from '../../packages/contracts/index.ts'
import './style.css'
const invoke = (
  window as unknown as { __TAURI__: { core: { invoke: (name: string, args?: object) => Promise<unknown> } } }
).__TAURI__.core.invoke
const view = (window as unknown as { d0View: string }).d0View
type Frame = { seq: number; line?: string; tail?: string[]; offline?: boolean }
function App() {
  const [en, lang] = useState(false),
    [dark, theme] = useState(matchMedia('(prefers-color-scheme: dark)').matches),
    [frame, update] = useState<Frame>(),
    [lines, log] = useState<string[]>([])
  const t = (a: string, b: string) => (en ? b : a)
  useEffect(() => {
    let first = true
    let count = 0
    let bulk = false
    const feed = (e: Event) => {
      const data = (e as CustomEvent<Frame>).detail
      update(data)
      if (!bulk && data.seq >= 10000) {
        bulk = true
        void invoke('report', { stage: 'bulk-ok', seq: data.seq })
      }
      if (++count === 10) void invoke('report', { stage: 'stream-ok', seq: data.seq })
      if (data.tail) log(data.tail)
      if (data.line) log((old) => [...old.slice(-9), data.line!])
      if (first || data.offline || data.tail) {
        first = false
        void invoke('report', { stage: data.offline ? 'offline' : 'snapshot', seq: data.seq })
      }
    }
    window.addEventListener('frame', feed)
    void invoke('ready')
    return () => window.removeEventListener('frame', feed)
  }, [])
  return (
    <article data-dark={dark}>
      <header>
        <b>{product.name} Runner</b>
        <small>D0 · {t('合成任务', 'Synthetic')}</small>
        <button type="button" id="lang" onClick={() => lang(!en)}>
          {en ? '中文' : 'EN'}
        </button>
        <button type="button" id="theme" onClick={() => theme(!dark)}>
          {dark ? '☀' : '☾'}
        </button>
      </header>
      <section>
        <strong>
          {!frame
            ? t('连接中', 'Connecting')
            : frame.offline
              ? t('服务不可用 · 自动重连中', 'Offline · reconnecting')
              : t('●  服务在线', '●  Connected')}
        </strong>
        <h1>{frame?.offline ? '—' : (frame?.seq.toLocaleString() ?? '…')}</h1>
        {t('累计合成日志 · 仅展示采样', 'Synthetic lines · sampled preview')}
      </section>
      {view !== 'panel' && (
        <pre>
          {frame?.offline
            ? t('请检查 D0 临时服务，恢复后自动同步。', 'Check the temporary D0 service.')
            : lines.join('\n')}
        </pre>
      )}
      <footer>
        <button type="button" onClick={() => invoke('open_view', { label: view === 'panel' ? 'main' : 'detail' })}>
          {view === 'panel' ? t('管理窗口', 'Open manager') : t('任务详情', 'Run details')}
        </button>
        <button type="button" onClick={() => invoke('pick')}>
          {t('选择文件（不读取）', 'Pick file · no read')}
        </button>
      </footer>
    </article>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
