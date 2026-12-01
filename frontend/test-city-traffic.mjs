import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const dir = await mkdtemp(join(tmpdir(), 'smartnet-city-'))
try {
  const outfile = join(dir, 'fixture.mjs')
  const root = fileURLToPath(new URL('.', import.meta.url))
  await build({ entryPoints: [join(root, 'src', 'city', 'traffic.headless.fixture.ts')], bundle: true, platform: 'node', format: 'esm', outfile, absWorkingDir: root })
  const { runCityTrafficHeadless, runCityFailureTrafficCheck } = await import(pathToFileURL(outfile))
  runCityTrafficHeadless()
  runCityFailureTrafficCheck()
  console.log('city traffic and closed-road rerouting checks passed')
} finally {
  await rm(dir, { recursive: true, force: true })
}
