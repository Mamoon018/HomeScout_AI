/** Serialize real extension packets and decode them with the real Python schema.
 * Synthetic captures only: no browser, HTTP, provider or database calls. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '../..')
const compiled = await build({
  stdin: { contents: `
    export { packAction } from './browser-extension/src/actionTransport'
    export { compactMapFile } from './browser-extension/src/executionStore'
    export { workflowInput, initialWorkflow } from './browser-extension/src/queueDiscovery'
    export { inputSchema } from './frontend/src/features/apartment-search/types/task'
  `, resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node',
})
const { packAction, compactMapFile, workflowInput, initialWorkflow, inputSchema } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
const python = process.env.ACTION_CONTRACT_PYTHON ?? resolve(root, 'backend/.venv/Scripts/python.exe')
const results = []
for (const site of ['https://www.apartments.com/', 'https://www.wg-gesucht.de/']) {
  for (const withWorkflow of [false, true]) {
    const task_id = '22345678-1234-4234-8234-123456789012'
    const ss_id = '32345678-1234-4234-8234-123456789012'
    const input = { task_id, key: '12345678-1234-4234-8234-123456789012', origin: 'https://localhost:8443', frontend_tab_id: 7,
      input: inputSchema.parse({ version: 1, requirements: 'A furnished apartment under €1800. 日本 🏠', target_sites: [site] }) }
    const capture = { task_id, ss_id, status: 'completed', target_site: site, compact_element_map_file: `${ss_id}.json`,
      annotated_screenshot: 'data:image/png;base64,iVBORw0KGgo=' }
    capture.compact_element_map = compactMapFile({ captureId: ss_id, timeOrigin: 1, url: site, title: 'Synthetic page',
      header: '', content: '[0]<button>Search</button>', footer: '', viewport: { width: 900, height: 600, devicePixelRatio: 1 }, scope: 'test', element_ids: [0] }, capture)
    if (withWorkflow) capture.workflow = workflowInput({ ...initialWorkflow(task_id), visited_urls: [site] })
    const packet = await packAction(input, capture)
    const check = spawnSync(python, ['-c', `
import json, sys
from src.schemas.apartment_ui_action import decode_action_frame
from src.exceptions.apartment_search_sites import ActionProtocolError
try:
    request = decode_action_frame(sys.stdin.buffer.read())
    print(json.dumps({"ok": True, "target_site": request.header.target_site, "workflow": "workflow" in request.element_map}))
except ActionProtocolError as exc:
    print(json.dumps({"ok": False, "reason": exc.reason, "diagnostics": exc.diagnostics}))
    sys.exit(1)
`], { cwd: resolve(root, 'backend'), input: Buffer.from(packet), encoding: 'utf8' })
    assert.equal(check.status, 0, check.stdout + check.stderr)
    const result = JSON.parse(check.stdout)
    assert.equal(result.target_site, site)
    assert.equal(result.workflow, withWorkflow)
    results.push(result)
  }
}
console.log(JSON.stringify({ ok: true, liveLlmCalls: false, checks: results }, null, 2))
