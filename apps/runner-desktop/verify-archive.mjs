// Run against the signed app extracted from the candidate ZIP, not the staging app.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { chromium } from 'playwright'

const [out, version] = process.argv.slice(2)
assert.match(version, /^[0-9a-f]{6}\.\d{6}$/)
const contents = join(out, 'Runner.app/Contents')
const binary = readFileSync(join(contents, 'MacOS/runner'))
const service = readFileSync(join(contents, 'Resources/service.mjs'))
assert(service.equals(readFileSync('.audit/desktop/service.mjs')), 'Archived service differs from esbuild output')
assert(service.includes('initialLimit'), 'Archived service missing combined approval')
assert(service.includes('approveBackground'), 'Archived service missing background approval')

// Tauri caches old builds too. Use the cache only to locate compressed ranges;
// decode the bytes from the archived executable and compare to this build.
const assets = new Map()
const ranges = []
const cache = join(process.env.CARGO_TARGET_DIR, 'release/build/runner-d0-*/out/tauri-codegen-assets/*')
for (const path of globSync(cache)) {
  const compressed = readFileSync(path)
  const offset = binary.indexOf(compressed)
  if (offset < 0) continue
  const bytes = brotliDecompressSync(binary.subarray(offset, offset + compressed.length))
  ranges.push({ offset, size: compressed.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  if (path.endsWith('.html')) assets.set('/index.html', bytes)
  else assets.set(createHash('sha256').update(bytes).digest('hex'), bytes)
}
const html = assets.get('/index.html')?.toString()
assert(html, 'Missing embedded index.html')
const files = new Map([['/index.html', Buffer.from(html)]])
for (const [, url] of html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+)"/g)) {
  const expected = readFileSync(join(import.meta.dirname, 'preview-dist', url))
  const bytes = assets.get(createHash('sha256').update(expected).digest('hex'))
  assert(bytes?.equals(expected), `Stale or missing embedded asset: ${url}`)
  files.set(url, bytes)
}
assert(
  [...files.keys()].some((url) => url.endsWith('.js')),
  'No embedded frontend script',
)
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM ?? '/Applications/Chromium.app/Contents/MacOS/Chromium',
})
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 980, height: 850 } })
  page.setDefaultTimeout(5000)
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    const body = files.get(path)
    if (!body) return route.abort()
    return route.fulfill({
      body,
      contentType: path.endsWith('.svg') ? 'image/svg+xml' : path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
    })
  })
  await page.addInitScript((version) => {
    const state = location.search.slice(1)
    window.d0View = state === 'panel' ? 'panel' : 'main'
    window.actions = []
    const agent = {
      id: 'sample',
      name: 'Synthetic Agent',
      model: 'synthetic',
      selectedModel: 'synthetic',
      agentId: 'example',
      profile: 'codex',
      bot: 'Example',
      alias: 'Example Mac',
      engine: 'codex',
      state: 'online',
      account: '00000000-0000-4000-8000-000000000001',
      projects: ['TEST'],
    }
    if (state !== 'disabled') agent.background = { limit: state === 'pending' ? 0 : 5, used: 0, platform: 20, resources: true }
    if (state === 'blocked') agent.background = { ...agent.background, resources: false, reported: 'BACKGROUND_RESOURCE_BLOCKED' }
    const request = {
      id: 'sample',
      status: state === 'capped' ? 'pending' : ['pending', 'expired'].includes(state) ? state : 'approved',
      permissions: state === 'work' ? ['work'] : ['work', 'background'],
    }
    window.__TAURI__ = {
      core: {
        invoke: async (_, args) => {
          const result = {
            buildId: state === 'legacy' ? undefined : version,
            paused: false,
            mode: 'ready',
            pid: 42,
            tools: [],
          }
          if (args.method === 'resources' && args.input.action === 'limit') window.actions.push(args.input)
          if (args.method === 'resources' && args.input.action === 'status') {
            result.data = {
              schedule: { zone: 'UTC', windows: [], excluded: [], strict: false, acOnly: false },
              until: 0, quiet: null, muteUntil: 0, muted: false, level: 1,
              reading: { battery: null, load: 125, diskMiB: 5000, memory: 1 },
              reasons: ['pressure'], background: false, foreground: true, continue: true, rssMiB: 42,
            }
          }
          if (args.method === 'runtime') {
            if (args.input.action !== 'status') window.actions.push(args.input)
            if (args.input.action === 'approveBackground') request.permissions.push('background')
            result.data = { enabled: true, isolated: true, devices: [], agents: [agent], requests: [request] }
          }
          return result
        },
      },
    }
  }, version)
  for (const state of ['panel', 'work', 'both', 'blocked', 'pending', 'capped', 'expired', 'disabled', 'legacy']) {
    await page.goto(`https://desktop.test/index.html?${state}`)
    await page.locator('.rd-brand img').evaluate((img) => img.decode())
    assert.equal(await page.locator('.rd-version').innerText(), version, 'Archived UI version mismatch')
    if (state === 'panel') continue
    await page.locator('nav button').filter({ hasText: 'Agents' }).click()
    await page.getByText('Synthetic Agent').waitFor()
    const mismatch = page.getByText(/与本机服务版本/)
    if (state === 'legacy') await mismatch.waitFor()
    else assert.equal(await mismatch.count(), 0)
    if (state === 'disabled') await page.getByText(/后台执行未启用或本地服务版本过旧/).waitFor()
    if (state === 'blocked') {
      await page.getByText(/资源策略受限/).waitFor()
      await page.getByText(/一分钟负载 125%/).waitFor()
    }
    if (state === 'both') {
      await page.getByText(/工作项和后台执行均已授权/).waitFor()
      await page.screenshot({ path: join(out, 'background-both.png') })
    }
    const button = page.getByRole('button', { name: '验证并补充后台授权', exact: true })
    const count = await button.count()
    console.log(`ZIP ${version} ${state} approveBackground buttons=${count}`)
    assert.equal(count, Number(state === 'work'))
    assert.deepEqual(await page.evaluate(() => window.actions), [])
    if (state === 'pending' || state === 'capped') {
      const limit = page.locator('input[name=initialLimit]')
      await page.locator('input[value=work]').check()
      assert.equal(await limit.count(), 0)
      await page.locator('input[value=background]').check()
      const expected = { action: 'approve', id: 'sample', permissions: ['work', 'background'], minutes: 15 }
      if (state === 'pending') {
        assert.equal(await limit.inputValue(), '')
        await limit.fill('3')
        expected.initialLimit = 3
        await page.screenshot({path: join(out, 'background-combined.png')})
      } else assert.equal(await limit.count(), 0)
      await page.getByRole('button', {name:'验证并批准', exact:true}).click()
      await page.waitForFunction(() => window.actions.length > 0)
      assert.deepEqual(await page.evaluate(() => window.actions), [expected])
    }
    if (state === 'work') {
      await button.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(out, 'background-work.png') })
      await button.click()
      await button.waitFor({ state: 'detached' })
      await page.getByText(/工作项和后台执行均已授权/).waitFor()
      assert.deepEqual(await page.evaluate(() => window.actions), [{ action: 'approveBackground', id: 'sample' }])
    }
  }
  writeFileSync(join(out, 'embedded-assets.json'), JSON.stringify({ version, ranges }, null, 2))
  console.log('ZIP embedded assets, two version labels and synthetic approval states: PASS')
} finally {
  await browser.close()
}
