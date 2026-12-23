import { it, expect } from 'vitest'
import { structure, withDocument } from './document.ts'
it('keeps structured tables, code, checkboxes, references and unsupported source', () => {
  const source =
    '# Plan\n\n- [x] @Atlas WEB-2 [artifact](attachment:abc)\n\n| key | value |\n|--|--|\n| a | b |\n\n```js\n42\n```\n\n<custom note="legacy"/>'
  const saved = structure(source)
  expect(saved.doc.content?.map((b) => b.type)).toEqual(
    expect.arrayContaining(['heading', 'taskList', 'table', 'codeBlock']),
  )
  expect(saved.original).toEqual(source)
  expect(saved.references).toEqual(['@Atlas', 'WEB-2', 'attachment:abc'])
  expect(withDocument('doc', { body: source, bodyDoc: { version: 0 } })).toMatchObject({ bodyDoc: { version: 1 } })
})
