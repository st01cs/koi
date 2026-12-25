import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'

export const reports = [
  ['sprint', '迭代进度', 'AreaChart', '累计完成', '项', ['周一', '周三', '周五'], [3, 8, 12]],
  ['bugs', '缺陷趋势', 'LineChart', '缺陷净增', '个', ['第一周', '第二周', '第三周'], [21, 0, -9]],
  ['coverage', '测试覆盖率', 'BarChart', '行覆盖率', '%', ['支付', '订单', '库存'], [93, 88, 76]],
  ['latency', '性能基准', 'BarChart', 'P95 延迟', 'ms', ['基线', '缓存', '索引'], [320, 185, 128]],
  ['bots', '多 Bot 汇总', 'DonutChart', '已复核', '项', ['Atlas', 'Nova', 'Echo'], [12, 7, 5]],
  ['risk', '项目风险', 'PieChart', '高风险依赖', '项', ['支付', '库存', '物流'], [6, 4, 2]],
  ['options', '技术方案对比', 'BarChart', '预计工期', '天', ['原地升级', '并行迁移', '分批替换'], [16, 25, 19]],
  ['brief', '移动简报', 'BarChart', '今日工作', '项', ['完成', '待评审', '等待跨团队确认并完成安全复核'], [11, 5, 2]],
].map(([key, title, chart, label, unit, names, values]) => {
  const rows = names.map((name, i) => ({ name, value: values[i] }))
  const summary = `${title}：${names[0]}${label} ${values[0]} ${unit}`
  const linked = key === 'sprint'
  const source = `root = Stack([metric, chart, ${linked ? 'details, ' : ''}note])
metric = Metric("${names[0]}${label}", ${values[0]}, "${unit}")
chart = ${chart}("${title}（${unit}）", "rows", "name", "value")
note = Callout("合成样例，仅用于阅读验证。")${linked ? '\ndetails = DataTable("完成明细", "rows")' : ''}`
  const content = {
    blocks: [
      { type: 'text', markdown: true, text: `**${title}** · ${label}` },
      { type: 'visual', source, summary, origin: 'example' },
      { type: 'text', text: `${title}共 ${rows.length} 组数据。` },
    ],
    datasets: { rows },
  }
  return { key, summary, content }
})
const screens = ['desktop', 'dark', 'mobile']
const threads = ['issue', 'messages']
export const visualImages = threads.flatMap((thread) => [
  `visual-${thread}-inline`,
  `visual-${thread}-selected`,
  `visual-${thread}-table`,
  ...screens.flatMap((screen) => reports.map(({ key }) => `visual-${thread}-${screen}-${key}`)),
])

// verify.mjs copies this file into the isolated build next to the fixture helpers.
if (import.meta.main) {
  const { API_URL, VISUAL_PROOF } = process.env
  assert.match(API_URL, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert(VISUAL_PROOF)
  const { setup } = await import('./bot-flow.ts')
  const { admin, owner, workspace, project } = await setup()
  const projectId = project.id
  const issue = await admin.post('/issues', { projectId, title: '迭代质量复盘' })
  const bot = await admin.post('/bots', { name: 'Atlas', username: 'atlas', template: 'engineer' })
  await admin.patch(`/bots/${bot.id}`, { version: bot.version, state: 'active' })
  const room = await admin.post('/conversations', { participantIds: [bot.id], projectId, topic: '研发周报' })
  const messages = `/conversations/${room.id}/messages`
  for (const thread of threads) {
    const comment = thread === 'issue'
    const route = comment ? '/records' : messages
    const expected = new Map()
    for (const { key, content } of reports) {
      const body = comment ? { kind: 'comment', issueId: issue.id, data: { content } } : { content }
      const retry = `visual-${thread}-${key}`
      const { id } = await admin.post(route, body, retry)
      expected.set(id, content)
      assert.equal((await admin.post(route, body, retry)).id, id)
      const saved = await admin.get(`${route}/${id}/content?revision=1`)
      assert.deepEqual(saved.blocks, content.blocks)
      assert.deepEqual(saved.datasets, content.datasets)
      console.log('readback', thread, key, id)
    }
    const feed = await admin.get(comment ? `/records?issueId=${issue.id}&kind=comment` : messages)
    assert.equal(feed.items.length, reports.length)
    for (const item of feed.items) {
      const doc = comment ? item.data.content : item.content
      assert.deepEqual(doc.blocks, expected.get(item.id).blocks)
      expected.delete(item.id)
    }
  }

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  try {
    const desktop = { width: 1480, height: 950 }
    const context = await browser.newContext({ viewport: desktop, locale: 'zh-CN' })
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:API_URL})
    const offsite=[]
    page.on('request',req=>{if(/^https?:/.test(req.url())&&new URL(req.url()).origin!==API_URL)offsite.push(req.resourceType())})
    const times={open:[],filter:[]}
    const id = (name) => page.getByTestId(name)
    const viewer = id('visual-viewer')
    const control = (name) => viewer.getByTestId(`visual-${name}`)
    const capture = async (name) => {
      const path = join(VISUAL_PROOF, `visual-${name}`)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.mouse.move(1,1)
      await page.screenshot({ path: `${path}.png`, animations: 'disabled' })
      writeFileSync(`${path}.aria.txt`, await page.locator('body').ariaSnapshot())
      console.log('captured', name)
    }
    await page.goto(API_URL)
    await page.fill('[name=email]', owner.email)
    await page.fill('[name=password]', owner.password)
    await id('auth-submit').click()
    await id('nav-messages').waitFor()
    for (const screen of screens) {
      await id('theme').waitFor()
      if (screen !== 'desktop') await id('theme').click()
      if (screen === 'mobile') {
        await page.emulateMedia({ colorScheme: 'light' })
        await page.setViewportSize({ width: 390, height: 844 })
      }
      const theme = { desktop: 'light', dark: 'dark', mobile: 'system' }[screen]
      await page.locator(`html[data-theme=${theme}]`).waitFor()
      for (const thread of threads) {
        const issueView = thread === 'issue'
        const view = issueView ? `board&issue=${issue.id}` : 'messages'
        await page.goto(`${API_URL}/?space=${workspace.id}&project=${projectId}&view=${view}`)
        const feed = id(issueView ? 'issue-detail' : 'messages-feed')
        const open = async () => {
          if (!issueView) await id(`messages-room-${room.id}`).click()
          await feed.getByTestId('visual-block').nth(reports.length - 1).waitFor()
          assert.equal(await feed.getByTestId('visual-block').count(), reports.length)
          await feed.getByTestId('content-markdown').nth(reports.length - 1).waitFor()
        }
        await open()
        await page.reload()
        await open()
        for (const { key, summary, content } of reports) {
          const name = `${thread}-${screen}-${key}`
          console.log('opening', name)
          const block = feed.getByTestId('visual-block').filter({ hasText: summary })
          const expand = block.getByTestId('visual-expand')
          await expand.focus()
          const interact = screen === 'desktop' && key === 'sprint'
          if (interact) {
            await block.getByRole('img').locator('svg').first().waitFor()
            await expand.scrollIntoViewIfNeeded()
            await capture(`${thread}-inline`)
            const linkButton = block.locator('..').getByTestId('visual-copy-link')
            await linkButton.click()
            const link=await page.evaluate(()=>navigator.clipboard.readText())
            assert.equal(new URL(link).origin,API_URL)
            const tab=await page.context().newPage()
            try {
              await tab.goto(link)
              await tab.getByTestId('visual-block').filter({hasText:summary}).waitFor({timeout:8000})
            } finally { await tab.close() }
          }
          await expand.evaluate(el=>el.addEventListener('click',()=>performance.mark('report-open'),{once:true,capture:true}))
          if (screen === 'mobile') await expand.click()
          else await expand.press('Enter')
          await viewer.waitFor()
          const point = control('select').first()
          await viewer.getByRole('img').locator('svg').first().waitFor()
          await point.waitFor()
          times.open.push(await page.evaluate(()=>performance.measure('ready','report-open').duration))
          assert.deepEqual(
            await control('select').evaluateAll((buttons) => buttons.map((b) => b.textContent)),
            content.datasets.rows.map(({ name, value }) => `${name} ${value}`),
          )
          await capture(name)
          if (key === 'sprint') {
            if (interact){
              const samples=await viewer.evaluate(async el=>{
                const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
                const durations=[]
                for(let i=0;i<10;i++){
                  const start=performance.now()
                  el.querySelector('[data-testid=visual-select]').click()
                  await frames()
                  if(el.querySelectorAll('tbody tr').length!==1)throw Error('missing linked row')
                  durations.push(performance.now()-start)
                  el.querySelector('[data-testid=visual-clear]').click()
                  await frames()
                  if(el.querySelectorAll('tbody tr').length!==3)throw Error('filter did not reset')
                }
                return durations
              })
              times.filter.push(...samples)
              await control('maximize').click()
            }
            await point.press('Enter')
            await control('clear').waitFor()
            const linkedRows = viewer.getByRole('table').locator('tbody tr')
            assert.equal(await linkedRows.count(), 1)
            assert.match(await linkedRows.innerText(), /周一/)
            if (interact) await capture(`${thread}-selected`)
            await control('clear').click()
            assert.equal(await linkedRows.count(), content.datasets.rows.length)
            await control('table').click()
            await viewer.getByRole('table').nth(1).waitFor()
            for (const { name, value } of content.datasets.rows) {
              const row = viewer.getByRole('table').first().getByRole('row').filter({ hasText: name })
              await row.getByText(String(value), { exact: true }).waitFor()
            }
            if (interact) await capture(`${thread}-table`)
            await control('table').click()
          }
          if (interact) {
            await control('maximize').click()
            await page.keyboard.press('Escape')
          } else await control('close').click()
          await viewer.waitFor({ state: 'hidden' })
          await block.locator('[data-testid=visual-expand]:focus').waitFor()
        }
      }
    }
    assert.deepEqual(offsite,[])
    writeFileSync(join(VISUAL_PROOF,'visual-timing.json'),JSON.stringify({browser:browser.version(),...times}))
    for (const [action,values] of Object.entries(times)){
      const sorted=values.toSorted((a,b)=>a-b)
      console.log(action,'ms',values.length,'min',sorted[0],'p95',sorted[Math.ceil(values.length*.95)-1],'max',sorted.at(-1))
    }
  } finally {
    await browser.close()
  }
}
