import { MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TaskList, TaskItem } from '@tiptap/extension-list'
const markdown = new MarkdownManager({ extensions: [StarterKit, TableKit, TaskList, TaskItem] })
export function structure(source: string) {
  const references = Array.from(
    source.matchAll(/(?:@[^\s,，]+|\b[A-Z][A-Z0-9_]*-\d+\b|attachment:[A-Za-z0-9-]+)/g),
    (m) => m[0],
  )
  try {
    const doc = markdown.parse(source)
    return {
      version: 1,
      doc,
      references,
      ...(markdown.serialize(doc).trim() !== source.trim() ? { original: source } : {}),
    }
  } catch {
    return {
      version: 1,
      original: source,
      references,
      doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: source }] }] },
    }
  }
}
export function withDocument(kind: string, input: Record<string, unknown>) {
  if (!['comment', 'doc'].includes(kind)) return input
  const { bodyDoc, ...data } = input
  return typeof data.body === 'string' ? { ...data, bodyDoc: structure(data.body) } : data
}
