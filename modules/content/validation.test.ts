import { describe, expect, it, vi, afterEach } from 'vitest'
import { parseContent, projectContent, contentSummary } from './validation.ts'

import { visualComponents, visualParams } from '../../packages/contracts/visual.ts'

function reports(source = 'root = Stack([chart])\nchart = BarChart("Bugs", "bugs", "module", "n")') {
  return {
    blocks: [
      { type: 'text', text: 'Results' },
      { type: 'visual', summary: 'Three defects', source },
      { type: 'text', text: 'End' },
    ],
    datasets: {
      bugs: [
        { module: 'A', n: 1 },
        { module: 'A', n: 2 },
      ],
    },
  }
}
const sample = reports()
afterEach(() => vi.unstubAllEnvs())
describe('visual documents', () => {
  it('reads named OpenUI nodes without a DOM and preserves summary order', () => {
    const doc = parseContent(sample)
    expect(contentSummary(doc)).toEqual('Results\n\nThree defects\n\nEnd')
    expect(projectContent(doc)).toEqual(doc)
  })
  it('accepts each component with the advertised arguments', () => {
    expect(visualComponents).toHaveLength(40)
    for (const name of visualComponents) {
      const args = visualParams[name]!.map((k) =>
        k === 'children'
          ? '[Text("hello")]'
          : k === 'dataset'
            ? '"bugs"'
            : k === 'value'
              ? '10'
              : k === 'x'
                ? '"module"'
                : '"n"',
      )
      expect(() => parseContent(reports(`root = ${name}(${args.join(',')})`)), name).not.toThrow()
    }
  })
  it.each([
    'root = Stack([root])',
    'root = Text("unfinished"',
    'root = Unknown()',
    'root = Stack([x,x])\nx = Text("double")',
    'root = Text("ok")\nsecret = Action("fetch")',
    'root = DataTable("t","missing")',
    'root = Text("ok", "extra")',
    'root = Text("ok") + foo',
    'root = ' + 'Stack(['.repeat(12) + 'Text("ok")' + '])'.repeat(12),
  ])('rejects unsafe or incomplete source %s', (source) => {
    expect(() => parseContent(reports(source))).toThrow(
      expect.objectContaining({ code: 'INVALID_CONTENT', path: 'blocks.1.source' }),
    )
  })
  it('requires explicit safe origin and enforces combined budgets', () => {
    expect(() =>
      parseContent({ blocks: [{ type: 'visual', summary: 'fake', origin: 'system', source: 'root = Divider()' }] }),
    ).toThrow()
    expect(() => parseContent({ blocks: [{ type: 'text', text: '大'.repeat(350000) }] })).toThrow(/1 MiB/)
    expect(() => parseContent({ blocks: Array(101).fill({ type: 'text', text: 'yes' }) })).toThrow()
    expect(() => parseContent({ ...sample, datasets: { bugs: Array(1001).fill({ module: 'A', n: 1 }) } })).toThrow(
      /1000/,
    )
  })
  it('downgrades disabled charts without exposing their dataset or changing the stored revision', () => {
    const doc = parseContent(sample)
    vi.stubEnv('KOI_VISUAL_DISABLED_COMPONENTS', 'BarChart')
    const safe = projectContent(doc)
    expect(safe.datasets).toEqual({})
    expect(safe.blocks[1]).toEqual({ type: 'text', text: 'Three defects' })
    expect(doc.blocks[1]?.type).toBe('visual')
  })
  it('materializes a deterministic aggregate without underlying rows', () => {
    const doc = parseContent({
      ...reports('root = BarChart("Total", "bugs", "module", "value")'),
      transforms: {
        bugs: [
          { op: 'group', field: 'module', measure: 'n', aggregate: 'sum' },
          { op: 'sort', field: 'value', top: 1, descending: true },
        ],
      },
    })
    expect(doc.datasets?.bugs).toEqual([{ module: 'A', value: 3 }])
    expect(parseContent(doc)).toEqual(doc)
  })
})
it('removes undisplayed columns and unused datasets before storage, with no restricted totals in shared summaries', () => {
  const doc = parseContent({
    ...sample,
    datasets: { bugs: [{ module: 'A', n: 1, private: 'x' }], other: [{ private: 'y' }] },
    sections: [
      {
        projectId: '00000000-0000-4000-8000-000000000001',
        content: { blocks: [{ type: 'text', text: 'not shared' }] },
      },
    ],
  })
  expect(doc.datasets).toEqual({ bugs: [{ module: 'A', n: 1 }] })
  expect(contentSummary(doc)).not.toContain('not shared')
})
