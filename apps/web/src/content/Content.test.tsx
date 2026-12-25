import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Language } from '../ui.tsx'
import { Content } from './Content.tsx'
import Markdown from './Markdown.tsx'
import Visual from './Visual.tsx'

function render(source: string, interactive = true) {
  const doc = {
    blocks: [],
    interactive,
    datasets: {
      days: [
        { day: 'Monday', done: 5 },
        { day: 'Tuesday', done: 8 },
      ],
    },
  }
  return renderToStaticMarkup(
    <Language.Provider value="en">
      <Visual source={source} doc={doc} actions={{ follow: () => {} }} />
    </Language.Provider>,
  )
}

it('renders OpenUI statements through the registry and shares authorized data between chart and table', () => {
  const html = render(`root = Stack([kpi, chart, table])
kpi = Metric("Closed", 13, "issues")
chart = BarChart("Sprint", "days", "day", "done")
table = DataTable("Completed", "days")`)
  expect(html).toContain('Closed')
  expect(html).toContain('13</b> issues')
  expect(html).toContain('Sprint')
  expect(html).toContain('Tuesday <b>8</b>')
  expect(html).toContain('<td>Tuesday</td><td>8</td>')
})
it('does not activate unfinished or unregistered components', () => {
  for (const source of ['root = FollowUp("send"', 'root = Stack([missing])', 'root = Foreign("send")']) {
    const html = render(source)
    expect(html).toContain('Summary only')
    expect(html).not.toContain('send')
  }
})
it('suppresses follow-ups and input controls when interactions are disabled', () => {
  const source = 'root = Stack([Search("Day", "days", "day"), FollowUp("Compare"), Text("Read only")])'
  expect(render(source)).toContain('Compare')
  const html = render(source, false)
  expect(html).not.toContain('Compare')
  expect(html).not.toContain('<input')
  expect(html).toContain('Read only')
})
it('keeps plain text intact and omits active HTML, external images and script links from explicit Markdown', () => {
  const text = '**plain** <script>bad()</script>'
  expect(renderToStaticMarkup(<Content content={undefined}>{text}</Content>)).toContain('**plain** &lt;script&gt;')
  const md = renderToStaticMarkup(
    <Markdown
      text={
        '**safe** <img src="https://example.invalid"> ![remote](https://example.invalid) [bad](javascript:alert(1))\n\n| key |\n| --- |\n| row |'
      }
    />,
  )
  expect(md).toContain('<strong>safe</strong>')
  expect(md).toContain('<td>row</td>')
  expect(md).not.toMatch(/<img|href=|javascript:|example.invalid/)
})
