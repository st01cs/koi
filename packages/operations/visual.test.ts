import { expect, it } from 'vitest'
import { disabledVisualComponents, visualSkill, barChart } from './visual.ts'

it('AC-VIS-11 filters both signatures and examples without mutating defaults', () => {
  const disabled = disabledVisualComponents({
    KOI_VISUAL_DISABLED_COMPONENTS: 'BarChart, LineChart',
    KOI_VISUAL_INTERACTION: '0',
  })
  const skill = visualSkill(disabled)
  expect(skill.version).toBe(1)
  expect(skill.components.Metric).toEqual(['label', 'value', 'unit'])
  for (const name of ['BarChart', 'LineChart', 'FollowUp', 'OpenReference', 'Search'])
    expect(JSON.stringify(skill)).not.toContain(name)
  expect(visualSkill().components.BarChart).toEqual(['title', 'dataset', 'x', 'y'])
})
it('AC-VIS-12 quotes chart literals without introducing extra statements', () => {
  const title = 'A")\nother = Text("not a statement'
  const content = barChart({ title, x: 'day', y: 'count', rows: [{ day: 'Tue', count: 3 }], summary: '3 open' })
  expect(content.blocks[0]).toMatchObject({
    source: `root = Stack([chart])\nchart = BarChart(${JSON.stringify(title)}, "series", "day", "count")`,
  })
})
