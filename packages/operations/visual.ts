import { z } from 'zod'
import { type ContentDocument, visualComponents, visualParams } from '../contracts/visual.ts'
import type { AddOperation } from './index.ts'

export const chartInput = z.strictObject({
  title: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))).min(1),
  summary: z.string().min(1),
})
export function barChart({ title, x, y, rows, summary }: z.infer<typeof chartInput>): ContentDocument {
  const args = [title, 'series', x, y].map((value) => JSON.stringify(value)).join(', ')
  return {
    blocks: [{ type: 'visual', summary, source: `root = Stack([chart])\nchart = BarChart(${args})` }],
    datasets: { series: rows },
  }
}
export function disabledVisualComponents(env: NodeJS.ProcessEnv) {
  const disabled = new Set(env.KOI_VISUAL_DISABLED_COMPONENTS?.split(',').map((name) => name.trim()))
  if (env.KOI_VISUAL_INTERACTION === '0')
    for (const name of ['Select', 'SegmentedControl', 'Toggle', 'Search', 'FollowUp', 'OpenReference'])
      disabled.add(name)
  return visualComponents.filter((name) => disabled.has(name))
}
export function visualGenerationEnabled(env: NodeJS.ProcessEnv) {
  return env.KOI_VISUAL_SUBMIT !== '0' && env.KOI_VISUAL_SKILL !== '0' && env.KOI_VISUAL_GENERATION !== '0'
}
export function visualSkill(disabled: string[] = []) {
  const components = Object.fromEntries(
    visualComponents.filter((name) => !disabled.includes(name)).map((name) => [name, visualParams[name]!]),
  )
  return {
    name: 'koi-visualize',
    version: 1,
    instructions:
      'Use visual validate before chat send or record create (kind comment); reuse the same idempotencyKey on retries. Read revisions with chat content or record content. Prefer text for simple answers. Respect explicit format requests. Compare categories with bars and trends with lines. Use named children under root = Stack([...]); share only authorized dataset columns. Label units, time range and source; distinguish examples from facts. Include an independent readable summary for every visual. Do not rely on color alone. Filters are local only; never embed commands, credentials or URLs. Validate before submission. Repair only the failing block at the returned field path, at most twice. Then replace it with its summary as text. Never repeat the business action.',
    components,
    example:
      components.Stack && components.BarChart
        ? barChart({
            title: 'Example: open issues',
            x: 'team',
            y: 'count',
            rows: [
              { team: 'A', count: 3 },
              { team: 'B', count: 5 },
            ],
            summary: 'Example: A has 3 open issues and B has 5.',
          })
        : components.Metric
          ? ({
              blocks: [
                {
                  type: 'visual',
                  summary: 'Example: 3 open issues.',
                  source: 'root = Metric("Open issues", 3)',
                  origin: 'example',
                },
              ],
            } satisfies ContentDocument)
          : undefined,
  }
}
export function registerVisual(add: AddOperation) {
  add('record content', 'Read a comment content revision / 查看评论内容修订', 'GET', '/records/:recordId/content', {
    recordId: z.uuid(),
    revision: z.int().positive().optional(),
  })
  add(
    'visual discover',
    'Read koi-visualize version, component signatures and example / 读取可视化指南',
    'GET',
    '/visual',
  )
  add(
    'visual validate',
    'Validate ordered content and summarize without publishing / 校验内容并返回摘要',
    'POST',
    '/visual/validate',
    { content: z.record(z.string(), z.unknown()) },
  )
  add(
    'visual chart',
    'Build and validate a bar chart without publishing / 构造柱状图',
    'POST',
    '/visual/chart',
    chartInput.shape,
  )
}
