// Run from the repository root with node --import tsx apps/runner-desktop/client/verify.mjs
import { readFileSync, mkdtempSync, rmSync, mkdirSync, realpathSync } from 'node:fs'
import { offlineDoctor } from '../../runner/desktop-offline.ts'
import { startDesktop } from '../../runner/desktop-service.ts'
import { request } from '../../../packages/runner-client/index.ts'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const bundle = await build({
  stdin: {
    resolveDir: import.meta.dirname,
    loader: 'tsx',
    contents: `
import {createRoot} from 'react-dom/client'
import {Desktop} from './Desktop.tsx'
let paused=false,stopped=false
window.calls=[]
async function request(command,input){
 if(location.pathname==='/service')return window.bridge(command,input)
 window.calls.push(command)
 if(window.rejectNext){window.rejectNext=false;throw Error('private error')}
 if(command==='pause')paused=true
 if(command==='resume')paused=false
 if(command==='emergency-stop'){stopped=true;paused=true}
 if(command==='recover')throw Error('declined')
 return {paused,mode:stopped?'stopped':paused?'paused':'ready',pid:42,tools:command==='tools'?[{name:'Example',path:'/synthetic/tool',fingerprint:'abc'}]:[]}
}
createRoot(document.body).render(<Desktop panel={location.pathname==='/panel'} request={request} offline={()=>window.offline()} openWindow={()=>window.opened=true}/>)`,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outfile: 'desktop.js',
})
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM ??
    (process.platform === 'darwin' ? '/Applications/Chromium.app/Contents/MacOS/Chromium' : undefined),
})
const root = realpathSync(mkdtempSync('/tmp/koi-ui-'))
const stop = await startDesktop(root, async () => 'gui')
try {
  mkdirSync('.audit/desktop', { recursive: true })
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(3000)
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<body style="margin:0"></body>' }),
  )
  async function render(path, width) {
    await page.setViewportSize({ width, height: 640 })
    await page.goto('http://desktop.test/' + path)
    for (const file of bundle.outputFiles)
      await (file.path.endsWith('.css')
        ? page.addStyleTag({ content: file.text })
        : page.addScriptTag({ content: file.text }))
  }
  const click = (name) => page.getByRole('button', { name }).click()
  await render('panel', 320)
  await click('Pause intake')
  await click('Resume intake')
  await page.evaluate(() => (window.rejectNext = true))
  await click('Pause intake')
  await page.getByRole('alert').waitFor()
  assert(!(await page.getByText('private error').count()))
  await click('Retry connection')
  await click('Scan tools')
  await page.getByText('Example').waitFor()
  assert.deepEqual(await page.evaluate(() => window.calls), ['status', 'pause', 'resume', 'pause', 'status', 'tools'])
  await page.screenshot({ path: '.audit/desktop/panel-en.png' })
  await click('Emergency stop')
  await click('Authenticate to recover')
  await page.getByText('Recovery not confirmed. Refresh status.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Resume intake' }).count(), 0)
  await click('Open window')
  assert(await page.evaluate(() => window.opened))
  await page.getByLabel('Theme').selectOption('dark')
  await page.getByLabel('Language').selectOption('zh')
  await render('window', 880)
  await page.getByText('预览服务在线，未启用真实执行').waitFor()
  assert.equal(await page.locator('.rd').evaluate((el) => getComputedStyle(el).colorScheme), 'dark')
  await page.screenshot({ path: '.audit/desktop/overview-zh.png' })
  const buttons = page.locator('nav button')
  assert.equal(await buttons.count(), 13)
  for (const language of ['zh', 'en']) {
    for (const button of await buttons.all()) {
      await button.press('Enter')
      assert.equal(await page.locator('h1').innerText(), await button.innerText())
    }
    if (language === 'zh') {
      await page.getByLabel('主题').selectOption('light')
      await page.getByLabel('语言').selectOption('en')
    }
  }
  await page.keyboard.press('Escape')
  await page.getByRole('heading', { name: 'Overview' }).waitFor()
  await buttons.first().press('End')
  await page.keyboard.press('Enter')
  await page.getByLabel('Theme').waitFor()
  await click('Tools and accounts')
  await click('Scan tools')
  await page.locator('summary').click()
  await page.getByText('/synthetic/tool').waitFor()
  await click('Hide navigation')
  await page.keyboard.press('Control+,')
  await page.getByLabel('Theme').waitFor()
  const errors = []
  const seen = new Set()
  page.on('pageerror', (error) => errors.push(error.name))
  await page.exposeFunction('bridge', async (command, input) => {
    try {
      const response = await request(`${root}/control.sock`, command, input)
      seen.add(command)
      return response
    } catch (error) {
      errors.push(command)
      throw error
    }
  })
  await render('service', 1040)
  for (let i = 0; i < 4; i++) await click(i === 3 ? 'Continue or skip pairing' : 'Next')
  const mode = page.getByRole('combobox', { name: /Service mode/ })
  assert.equal(await mode.inputValue(), 'check')
  await mode.selectOption('app')
  assert(await page.getByLabel('Start at login').isDisabled())
  await click('Next')
  await page.getByText(/Only while the app runs/).waitFor()
  await click('Save settings')
  await page.getByText('Save settings').waitFor({ state: 'hidden' })
  const configured = (await request(`${root}/control.sock`, 'status')).lifecycle
  assert.equal(configured.step, 6)
  assert.equal(configured.appOnly, true)
  for (const button of await buttons.all()) {
    await button.click()
    await page.locator('[aria-busy="true"]').first().waitFor({ state: 'hidden' })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const label = await button.innerText()
    if (label === 'Resources and policies') {
      await click('15 min')
      await page.getByText(/^Muted /).waitFor()
      assert.equal((await request(`${root}/control.sock`, 'status')).lifecycle.muted, true)
      await click('End temporary mute')
      await page.getByText('Not muted', { exact: true }).waitFor()
      assert.equal((await request(`${root}/control.sock`, 'status')).lifecycle.muted, false)
    }
    assert.deepEqual(
      await page.getByRole('alert').allTextContents(),
      label === 'Agents' ? ['Isolation unconfirmed. Execution blocked.'] : [],
      label,
    )
  }
  await page.screenshot({ path: '.audit/desktop/service-settings.png' })
  await click('Privacy mode')
  assert.equal(await buttons.count(), 0)
  await page.getByText('Emergency stop', { exact: true }).waitFor()
  await click('Exit privacy mode')
  await click('Logs and diagnostics')
  await click('Last 100 audit events')
  await page.getByLabel('Search events').fill('configure')
  await page.getByText(/gui · configure · ok/).waitFor()
  const day = (
    await page
      .getByText(/gui · configure · ok/)
      .first()
      .innerText()
  ).slice(0, 10)
  const from = page.getByLabel('From (UTC)')
  const through = page.getByLabel('Through (UTC)')
  const moduleFilter = page.getByRole('combobox', { name: 'Module' })
  await moduleFilter.selectOption('workspace')
  await page.getByText(/gui · configure · ok/).waitFor({ state: 'hidden' })
  await moduleFilter.selectOption('service')
  await through.fill('2000-01-01')
  await from.fill(day)
  await page.getByText('End date precedes start date').waitFor()
  assert.equal(await page.getByText('Preview local diagnostics').count(), 0)
  await through.fill(day)
  await page.getByText('Preview local diagnostics').click()
  const previewEvents = async () => JSON.parse(await page.locator('details pre').innerText()).events
  await moduleFilter.selectOption('workspace')
  assert.deepEqual(await previewEvents(), [])
  await moduleFilter.selectOption('service')
  await through.fill('')
  await from.fill('2099-01-01')
  assert.deepEqual(await previewEvents(), [])
  await from.fill('')
  await through.fill('2000-01-01')
  assert.deepEqual(await previewEvents(), [])
  await through.fill(day)
  await from.fill(day)
  const preview = await page.locator('details pre').innerText()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Confirm export' }).click()
  assert.equal(readFileSync(await (await downloaded).path(), 'utf8'), preview)
  const records = JSON.parse(preview).events
  assert(records.length && records.every((e) => e.action === 'configure'))
  assert(!preview.includes(root))
  for (const method of ['runtime', 'lifecycle', 'workspace', 'pair', 'distribution', 'resources'])
    assert(seen.has(method), method)
  assert.deepEqual(errors, [])
  await page.exposeFunction('offline', () => offlineDoctor(root))
  await stop()
  await page.evaluate(() => window.dispatchEvent(new Event('runner-refresh')))
  await click('Inspect offline')
  const offline = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export offline report' }).click()
  assert.deepEqual(JSON.parse(readFileSync(await (await offline).path(), 'utf8')), offlineDoctor(root))
  console.log('Offline report export after service shutdown passed')
  console.log('Desktop panel, bilingual navigation, setup and local service IPC passed')
} finally {
  await stop()
  rmSync(root, { recursive: true })
  await browser.close()
}
