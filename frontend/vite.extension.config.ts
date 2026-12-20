import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import { buildSync } from 'esbuild'

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env }
  const origins = (env.EXTENSION_FRONTEND_ORIGINS ?? 'https://localhost:5173').split(',').map(value => value.trim())
  const facade = new URL(env.EXTENSION_API_FACADE ?? origins[0])
  for (const origin of [...origins, facade.origin]) {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'https:' || parsed.origin !== origin || parsed.username || parsed.password) throw new Error('Extension configuration requires exact HTTPS origins')
  }
  if (facade.href !== facade.origin + '/') throw new Error('API facade must be an HTTPS origin without a path')
  const root = path.resolve(import.meta.dirname, '..')
  const output = env.EXTENSION_OUTPUT_DIR ? path.resolve(root, env.EXTENSION_OUTPUT_DIR) : undefined
  if (output && !output.startsWith(path.join(root, 'browser-extension') + path.sep)) throw new Error('Extension output must remain inside browser-extension')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'browser-extension/manifest.json'), 'utf8'))
  const backgroundProbe = env.EXTENSION_BACKGROUND_PROBE === 'true'
  const tagger = buildSync({ entryPoints: [path.join(root, backgroundProbe ? 'frontend/scripts/probeTagger.ts' : 'frontend/scripts/screenshotTagger.ts')], bundle: true, write: false, format: 'iife', target: 'chrome116', minify: true }).outputFiles[0].text
  manifest.externally_connectable.matches = [...new Set(origins.map(origin => `${new URL(origin).protocol}//${new URL(origin).hostname}/*`))]
  manifest.host_permissions = [`${facade.protocol}//${facade.hostname}/*`]
  if (env.EXTENSION_PUBLIC_KEY) manifest.key = env.EXTENSION_PUBLIC_KEY
  if (backgroundProbe) {
    manifest.name = 'HomeScout Background Test'
    manifest.action = { default_title: 'Open background action test' }
    // Separate test identity and output keep the installed initiation extension untouched.
    delete manifest.key
  }
  return {
    publicDir: false,
    define: { __FRONTEND_ORIGINS__: JSON.stringify(origins), __API_FACADE__: JSON.stringify(facade.origin), __BACKGROUND_PROBE__: JSON.stringify(backgroundProbe), __PROBE_TAGGER__: JSON.stringify(tagger) },
    plugins: [{ name: 'extension-manifest', generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify(manifest, null, 2) })
      if (backgroundProbe) this.emitFile({ type: 'asset', fileName: 'background-probe.html', source: fs.readFileSync(path.join(root, 'browser-extension/background-probe.html'), 'utf8') })
    } }],
    build: { outDir: output ?? path.join(root, backgroundProbe ? 'browser-extension/dist-background-probe' : 'browser-extension/dist'), emptyOutDir: true, target: 'chrome116', sourcemap: true,
      lib: { entry: backgroundProbe ? { serviceWorker: path.join(root, 'browser-extension/src/probeServiceWorker.ts'), 'background-probe': path.join(root, 'browser-extension/src/backgroundProbePage.ts') } : path.join(root, 'browser-extension/src/serviceWorker.ts'),
        formats: ['es'], fileName: (_format, name) => `${name}.js` } },
  }
})
