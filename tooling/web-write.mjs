import { chromium } from 'playwright'
import { screenshotPath } from './screenshots.ts'
const b = await chromium.launch({
  executablePath:
    process.env.CHROMIUM ||
    (process.platform === 'darwin' ? '/Applications/Chromium.app/Contents/MacOS/Chromium' : undefined),
  headless: true,
})
const p = await b.newPage({ viewport: { width: 1440, height: 910 } })
p.setDefaultTimeout(10000)
p.on('pageerror', (err) => console.error('page', err.message))
p.on('console', (msg) => {
  if (msg.type() === 'error') console.log(msg.text().slice(0, 250))
})
p.on('response', (r) => {
  if (r.status() >= 400) console.log(r.status(), r.url())
})
const id = (s) => p.getByTestId(s),
  click = (s) => id(s).click(),
  image = (s) => p.screenshot({ path: screenshotPath('web-' + s) })
try {
  await p.goto(process.env.WEB_URL ?? 'http://localhost:4311/')
  await click('auth-switch')
  await p.fill('[name=email]', `web-${crypto.randomUUID()}@example.test`)
  await p.fill('[name=name]', 'UI QA')
  await p.fill('[name=password]', crypto.randomUUID())
  await click('auth-submit')
  await p.fill('[name=workspace]', 'UI QA')
  await click('workspace-submit')
  await p.fill('[name=project]', 'UI Project')
  await p.fill('[name=key]', 'QA')
  await click('project-submit')
  await click('create-issue')
  await id('issue-title').fill('UI smoke')
  await p.locator('.tiptap').fill('test content')
  await click('issue-submit')
  await id('issue-detail').waitFor()
  await id('comment-body').fill('UI QA comment')
  await click('comment-submit')
  await p.getByText('UI QA comment', { exact: true }).waitFor()
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'web.txt', mimeType: 'text/plain', buffer: Buffer.from('QA') })
  await p.getByText('web.txt').waitFor()
  await p.locator('article').getByText('UI QA comment').waitFor()
  await click('edit-issue')
  await p.locator('input[name=title]').fill('QA edited')
  await p.getByText('保存修改').click()
  await p.getByRole('heading', { name: 'QA edited' }).waitFor()
  await click('detail-close')
  await id('issue-QA-1').waitFor()
  await p.reload()
  await id('issue-QA-1').waitFor()
  await click('issue-QA-1')
  await click('action-claim')
  await id('action-release').waitFor()
  await click('action-start')
  await click('action-checkpoint')
  await p.locator('textarea[name=summary]').fill('Saved checkpoint')
  await p.getByText('确认 · 保存检查点').click()
  await p.locator('summary').filter({ hasText: 'Saved checkpoint' }).waitFor()
  console.log('PASS onboarding/create/comment/upload/edit/reload/claim/start/checkpoint')
} catch (e) {
  console.error(e.message)
  console.log((await p.locator('body').innerText()).slice(0, 650))
  await image('failed')
  process.exitCode = 1
} finally {
  await b.close()
}
