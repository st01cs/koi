import { useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { Markdown } from '@tiptap/markdown'
import { Bold, Italic, List, Code2, Table, Heading2, ListChecks, Quote } from 'lucide-react'
import { useText } from './ui.tsx'

const extensions = [StarterKit.configure({ link: { openOnClick: false } }), TableKit, TaskList, TaskItem, Markdown]
export function Description({ value, doc }: { value: string; doc?: Record<string, unknown> | undefined }) {
  const editor = useEditor(
    { extensions, editable: false, content: doc ?? value, contentType: doc ? 'json' : 'markdown' },
    [value],
  )
  return <EditorContent editor={editor} className="w-read" />
}
export function Editor({ value, onChange }: { value: string; onChange: (md: string) => void }) {
  const t = useText(),
    [source, set] = useState(false)
  const editor = useEditor({
    extensions,
    content: value,
    contentType: 'markdown',
    onUpdate: ({ editor }) => onChange(editor.getMarkdown()),
  })
  if (!editor) return null
  const actions = [
    [Bold, t('粗体', 'Bold'), () => editor.chain().focus().toggleBold().run()],
    [Italic, t('斜体', 'Italic'), () => editor.chain().focus().toggleItalic().run()],
    [Heading2, t('标题', 'Heading'), () => editor.chain().focus().toggleHeading({ level: 2 }).run()],
    [List, t('列表', 'List'), () => editor.chain().focus().toggleBulletList().run()],
    [ListChecks, t('任务列表', 'Checklist'), () => editor.chain().focus().toggleTaskList().run()],
    [Quote, t('引用', 'Quote'), () => editor.chain().focus().toggleBlockquote().run()],
    [Code2, t('代码块', 'Code'), () => editor.chain().focus().toggleCodeBlock().run()],
    [Table, t('表格', 'Table'), () => editor.chain().focus().insertTable({ rows: 3, cols: 3 }).run()],
  ] as const
  return (
    <div className="w-editor">
      <div className="w-row">
        {!source &&
          actions.map(([Icon, name, action]) => (
            <button type="button" className="w-icon" title={name} onClick={action} key={name}>
              <Icon size={15} />
            </button>
          ))}
        <span className="w-grow" />
        <button
          type="button"
          className="w-btn flat"
          onClick={() => {
            if (source) editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
            set(!source)
          }}
        >
          {source ? t('富文本', 'Rich text') : 'Markdown'}
        </button>
      </div>
      {source ? (
        <textarea rows={7} data-testid="markdown" value={value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <EditorContent editor={editor} />
      )}
    </div>
  )
}
