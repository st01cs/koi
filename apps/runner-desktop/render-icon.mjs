// Run with node after changing the shared SVG. Tauri requires an RGBA PNG.
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'

const svg = readFileSync(new URL('../../packages/brand/koi.svg', import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM ?? '/Applications/Chromium.app/Contents/MacOS/Chromium',
})
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } })
  await page.setContent(`<body style="margin:0"><img width="1024" src="data:image/svg+xml;base64,${svg.toString('base64')}">`)
  await page.locator('img').evaluate((img) => img.decode())
  writeFileSync(new URL('src-tauri/icons/icon.png', import.meta.url), await page.screenshot({ omitBackground: true }))
} finally {
  await browser.close()
}
