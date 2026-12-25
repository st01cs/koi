import { contentSummary, parseContent } from '../../modules/content/index.ts'
import { barChart, chartInput, disabledVisualComponents, visualSkill } from '../../packages/operations/visual.ts'
import { fail, type Register } from './core.ts'

function validate(input: unknown) {
  const content = parseContent(input)
  return { content, summary: contentSummary(content) }
}
export function registerVisual(add: Register) {
  add('GET', '/visual', async () => {
    if (process.env.KOI_VISUAL_SKILL === '0' || process.env.KOI_VISUAL_GENERATION === '0') fail(404, 'VISUAL_DISABLED')
    return { ...visualSkill(disabledVisualComponents(process.env)), submit: process.env.KOI_VISUAL_SUBMIT !== '0' }
  })
  add('POST', '/visual/validate', async (c) => validate(c.body.content))
  add('POST', '/visual/chart', async (c) => {
    if (process.env.KOI_VISUAL_GENERATION === '0') fail(403, 'VISUAL_DISABLED')
    return validate(barChart(chartInput.parse(c.body)))
  })
}
