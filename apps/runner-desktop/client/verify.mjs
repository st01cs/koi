// Run from the repository root with node apps/runner-desktop/client/verify.mjs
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
async function request(command){
 window.calls.push(command)
 if(window.rejectNext){window.rejectNext=false;throw Error('private error')}
 if(command==='pause')paused=true
 if(command==='resume')paused=false
 if(command==='emergency-stop'){stopped=true;paused=true}
 if(command==='recover')throw Error('declined')
 return {paused,mode:stopped?'stopped':paused?'paused':'ready',pid:42,tools:command==='tools'?[{name:'Example',path:'/synthetic/tool',fingerprint:'abc'}]:[]}
}
createRoot(document.body).render(<Desktop panel={location.pathname==='/panel'} request={request} openWindow={()=>window.opened=true}/>)`,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outfile: 'desktop.js',
})
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? (process.platform === 'darwin' ? '/Applications/Chromium.app/Contents/MacOS/Chromium' : undefined) })
try {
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
  await page.screenshot({path:'.audit/desktop/panel-en.png'})
  await click('Emergency stop')
  await click('Authenticate to recover')
  await page.getByText('Recovery not confirmed. Refresh status.').waitFor()
  assert.equal(await page.getByRole('button',{name:'Resume intake'}).count(),0)
  await click('Open window')
  assert(await page.evaluate(() => window.opened))
  await page.getByLabel('Theme').selectOption('dark')
  await page.getByLabel('Language').selectOption('zh')
  await render('window', 880)
  await page.getByText('预览服务在线，未启用真实执行').waitFor()
  assert.equal(await page.locator('.rd').evaluate((el) => getComputedStyle(el).colorScheme), 'dark')
  await page.screenshot({path:'.audit/desktop/overview-zh.png'})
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
  console.log('Desktop synthetic panel and window passed')
} finally {
  await browser.close()
}
