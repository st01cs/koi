// Run from the repository root with node --import tsx apps/runner-desktop/client/verify.mjs
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:https'
import { writeFileSync, readFileSync, mkdtempSync, rmSync, mkdirSync, realpathSync } from 'node:fs'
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
window.approvals=[]
let quota=0
async function request(command,input){
 if(location.pathname==='/service')return window.bridge(command,input)
 if(command==='pair'&&window.showPersonal){
   if(input.action==='connections')return {data:{connections:['personal','shared'].map(purpose=>({purpose,baseUrl:'https://synthetic.invalid',workspace:purpose,deviceId:purpose,ownerId:'owner',alias:purpose}))}}
   if(input.action==='personal'){
     if(input.change){window.personalChange=input.change;window.active=input.change.type==='enable'?{...input.change,id:'trusted'}:undefined}
     return {data:{options:[{tool:'pin',label:'Synthetic account',limit:0}],ready:true,active:window.active}}
   }
 }
 if(command==='runtime'&&input?.action==='approveBackground'){
   if(input.id!=='sample')throw Error('wrong approval')
   window.supplemented=true
   input={action:'status'}
 }
 if(command==='runtime'&&input?.action==='approve'){
   window.calls.push('runtime:approve')
   window.approvals.push(input)
   throw Error('declined')
 }
 if(command==='resources'&&input?.action==='limit'){
   if(input.account!=='synthetic-account')throw Error('wrong account')
   quota=input.limit
   return {data:{}}
 }
 if(command==='runtime'&&input?.action==='status'&&window.showQuota)return {data:{
   enabled:true,isolated:true,devices:[],agents:[{id:'sample',state:'online',name:'Synthetic Agent',bot:'Example',alias:'Example Mac',engine:'codex',account:'synthetic-account',projects:['TEST'],background:{limit:quota,used:0,platform:20,resources:true,reported:window.supplemented?'eligible':'BACKGROUND_PERMISSION_REQUIRED'}}],
   requests:[{id:'sample',status:window.approvalState,permissions:window.approvalState==='approved'&&!window.supplemented?['work']:['work','background']}]
 }}
 if(input?.action==='catalog')return {data:{items:[],directories:[],accounts:[]}}
 window.calls.push(command)
 if(window.rejectNext){window.rejectNext=false;throw Error('private error')}
 if(command==='pause')paused=true
 if(command==='resume')paused=false
 if(command==='emergency-stop'){stopped=true;paused=true}
 if(command==='recover')throw Error('declined')
 return {buildId:'abc123.001234',paused,mode:stopped?'stopped':paused?'paused':'ready',pid:42,tools:command==='tools'?[{name:'Example',path:'/synthetic/tool',fingerprint:'abc'}]:[]}
}
createRoot(document.body).render(<Desktop version="abc123.001234" panel={location.pathname==='/panel'} request={request} offline={()=>window.offline()} openWindow={()=>window.opened=true}/>)`,
  },
  bundle: true,
  define: { 'import.meta.url': 'location.href' },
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
  async function checkVersion() {
    const version = page.getByText('abc123.001234', { exact: true })
    const box = await version.boundingBox()
    assert(box && box.x < 32 && Math.abs(box.y + box.height - 640) < 2)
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
  await checkVersion()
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
  await checkVersion()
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
  await page.evaluate(()=>{window.showPersonal=true})
  await click('Services and spaces')
  await page.getByText('Trusted personal device (optional)',{exact:true}).click()
  const enable=page.getByRole('button',{name:'Authenticate and enable'})
  await enable.waitFor()
  assert(await enable.isDisabled())
  await page.getByLabel('Tool and account',{exact:false}).filter({has:page.locator('option')}).selectOption('pin')
  await page.getByLabel('Work in all platform-authorized').check()
  await page.getByLabel('Allow background runs').check()
  await page.getByLabel('Shared account starts per day').fill('3')
  await enable.click()
  await click('Revoke and stop inherited Agents')
  await enable.waitFor()
  assert.deepEqual(await page.evaluate(()=>window.personalChange),{type:'revoke',id:'trusted'})
  console.log('Personal trust opt-in and revocation: PASS (synthetic IPC)')
  await page.evaluate(() => { window.showQuota = true; window.approvalState = 'expired' })
  await click('Resources and policies')
  await click('Manage local background quota and approvals in Agents')
  await page.getByText('Request again', { exact: true }).waitFor()
  assert.equal(await page.getByLabel('Starts per day').count(), 1)
  await page.evaluate(() => (window.approvalState = 'pending'))
  await click('Needs attention')
  await page.getByText('Synthetic Agent').waitFor()
  assert.equal(await page.getByLabel('Starts per day').count(), 1)
  await click('Agents')
  await page.getByText(/Local quota is zero/).waitFor()
  await page.getByText(/Platform daily limit 20/).waitFor()
  await page.locator('input[value=work]').check()
  await page.locator('input[value=background]').check()
  const initial = page.getByLabel('Initial daily background quota (optional)')
  assert.equal(await initial.inputValue(), '')
  const submit = page.getByRole('button', { name: 'Verify and approve', exact: true })
  await submit.click()
  await initial.fill('3')
  await submit.click()
  const approval = { action: 'approve', id: 'sample', permissions: ['work', 'background'], minutes: 15 }
  assert.deepEqual(await page.evaluate(() => window.approvals), [approval, { ...approval, initialLimit: 3 }])
  await page.getByText(/Local quota is zero/).waitFor()
  await page.locator('input[value=work]').uncheck()
  assert.equal(await initial.count(), 0)
  await page.locator('input[value=background]').uncheck()
  await page.getByText('Adjust local background quota').click()
  await page.getByLabel('Starts per day').fill('2')
  await click('Verify and save quota')
  await page.getByText(/Local account used today 0 \/ 2/).waitFor()
  assert(await page.getByText(/Local quota is zero/).isHidden())
  assert.equal(await page.locator('input[name=permissions]:checked').count(), 0)
  await page.getByRole('button', { name: 'Verify and approve' }).waitFor({ timeout: 2000 })
  assert.equal(await page.evaluate(() => window.approvals.length), 2)
  await page.screenshot({ path: '.audit/desktop/background-quota.png' })
  await page.evaluate(() => (window.approvalState = 'approved'))
  await click('Authorizations')
  await page.getByText('Revoke', { exact: true }).waitFor()
  assert.equal(await page.getByLabel('Starts per day').inputValue(), '2')
  await page.getByText(/Work approved, background execution not approved/).waitFor()
  await page.screenshot({path:'.audit/desktop/background-missing.png'})
  await click('Verify and approve background execution')
  await page.getByText(/Reported eligible/).waitFor()
  assert.equal(await page.getByLabel('Starts per day').inputValue(), '2')
  assert.equal(await page.getByRole('button',{name:'Verify and approve background execution'}).count(),0)
  console.log('Work-only approval: explicit background supplement, quota unchanged')
  console.log('Synthetic Agent: zero local quota diagnosed, correct account updated, platform limit unchanged')
  await page.evaluate(() => (window.showQuota = false))
  await click('Tools and accounts')
  await click('Scan again')
  await page.getByLabel('Directory or tool file path').waitFor()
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
    if (label === 'Tools and accounts') {
      const path = `${root}/codex`
      writeFileSync(path, '#!/bin/sh\n[ "$1" = --version ] && echo 9.8.7\n', { mode: 0o700 })
      await page.getByLabel('Directory or tool file path').fill(path)
      await page.locator('.tm-manager').getByRole('button', { name: 'Add', exact: true }).click()
      const item = page.locator('.tm-item').filter({ hasText: path })
      await item.getByRole('button', { name: 'Verify version' }).click()
      await item.getByRole('button', { name: 'Confirm' }).click()
      await page.getByText('Version verified.').waitFor({ timeout: 10000 })
      assert.match(await item.innerText(), /9\.8\.7/)
      console.log('Manual tool registration and isolated version check over GUI IPC passed')
    }
    if (label === 'Services and spaces') {
      const toggle = page.getByText('Pair with a code', { exact: true })
      const code = page.getByLabel('One-time code')
      await toggle.waitFor()
      assert(await code.isHidden())
      assert(await page.getByRole('button', { name: 'Start browser pairing' }).isVisible())
      await toggle.click()
      await code.fill('synthetic')
      await toggle.click()
      assert(await code.isHidden())
      await toggle.press('Enter')
      assert.equal(await code.inputValue(), 'synthetic')
      await code.clear()
      await toggle.click()
      console.log('Code pairing collapsed by default, keyboard reopen preserves input')
      writeFileSync(
        `${root}/tls.cnf`,
        '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=IP:127.0.0.1\n',
      )
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:prime256v1',
          '-nodes',
          '-days',
          '1',
          '-subj',
          '/CN=Synthetic',
          '-config',
          'tls.cnf',
          '-keyout',
          'tls.key',
          '-out',
          'root.crt',
        ],
        { cwd: root, stdio: 'pipe' },
      )
      const server = createServer({ key: readFileSync(`${root}/tls.key`), cert: readFileSync(`${root}/root.crt`) })
      try {
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
        await page.locator('input[name=url]').fill(`https://127.0.0.1:${server.address().port}`)
        await click('Start browser pairing')
        await page.getByText(/Untrusted certificate/).waitFor()
        await page.getByText('Private CA certificate (optional)').click()
        await page.getByLabel('Import root CA').setInputFiles(`${root}/root.crt`)
        await page.getByText(/SHA-256:/).waitFor()
        await click('Verify and save')
        await page.getByText(/TLS verified and saved/).waitFor()
        await page.screenshot({ path: '.audit/desktop/private-ca.png' })
        await click('Start browser pairing')
        await page.getByLabel('Challenge', { exact: true }).waitFor()
        await click('Cancel')
        await page.getByText('Private CA certificate (optional)').click()
        await click('Show current trust')
        await click('Remove private CA')
        await page.getByText('Using default trust.').waitFor()
        console.log('Private CA: refused before trust, verified, started pairing and removed through GUI IPC')
      } finally {
        server.close()
      }
    }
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
