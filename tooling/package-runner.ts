import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { version } from '../apps/runner/local.ts'
import { product } from '../packages/contracts/index.ts'

const output = resolve(process.argv[2] ?? '.audit/runner-package')
const name = `${product.name}-runner`
const target = `${name}-${version}-${process.platform}-${process.arch}`
if (!['linux', 'darwin'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch))
  throw Error('Unsupported Runner platform')
await mkdir(output, { recursive: true })
const temp = await mkdtemp(join(output, '.build-'))
try {
  const main = join(temp, 'main.mjs')
  const root = join(temp, 'root')
  await mkdir(root)
  const binary = join(root, name)
  const config = join(temp, 'sea.json')
  await build({
    entryPoints: ['apps/runner/cli.ts'],
    format: 'esm',
    target: 'node26',
    platform: 'node',
    bundle: true,
    outfile: main,
  })
  await writeFile(
    config,
    JSON.stringify({ main, mainFormat: 'module', output: binary, disableExperimentalSEAWarning: true }),
  )
  execFileSync(process.execPath, [`--build-sea=${config}`], { stdio: 'inherit' })
  if (process.platform === 'darwin') execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', binary])
  if (execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim() !== version)
    throw Error('Runner self-check failed')
  const archive = `${target}.tar.gz`
  execFileSync('/usr/bin/tar', ['-czf', join(temp, archive), '-C', root, name])
  const files = [archive]
  if (process.platform === 'darwin') {
    const pkg = `${target}.pkg`
    execFileSync('/usr/bin/pkgbuild', [
      '--root',
      root,
      '--install-location',
      '/usr/local/bin',
      '--identifier',
      `io.${product.name}.runner`,
      '--version',
      version,
      join(temp, pkg),
    ])
    files.push(pkg)
  }
  const checksums = []
  for (const file of files) {
    const sha = createHash('sha256')
      .update(await readFile(join(temp, file)))
      .digest('hex')
    checksums.push(`${sha}  ${file}`)
    if (file === archive) {
      const formula = await readFile('packaging/runner/koi-runner.rb.in', 'utf8')
      await writeFile(
        join(output, `${name}.rb`),
        formula
          .replace('@VERSION@', version)
          .replace('@URL@', pathToFileURL(join(output, file)).href)
          .replace('@SHA256@', sha),
      )
    }
    await rename(join(temp, file), join(output, file))
  }
  await rename(binary, join(output, name))
  await writeFile(join(output, `${target}.sha256`), checksums.join('\n') + '\n')
  console.log(join(output, name))
} finally {
  await rm(temp, { recursive: true, force: true })
}
