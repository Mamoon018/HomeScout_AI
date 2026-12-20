// Isolated visual proposal only. No application files or running containers are changed.
import { chromium } from '../apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from '../../frontend/node_modules/esbuild/lib/main.js'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/annotation-preview')
await mkdir(output, { recursive: true })
const bundle = await build({
  stdin: { contents: await readFile(resolve(import.meta.dirname, 'frontend/scripts/screenshotTagger.ts'), 'utf8'), loader: 'ts',
    resolveDir: resolve(root, 'frontend/scripts'), sourcefile: 'annotation-preview-tagger.ts' },
  bundle: true, write: false, format: 'iife', target: 'chrome116',
  plugins: [{ name: 'preview-annotation-helper', setup(builder) {
    builder.onResolve({ filter: /screenshotAnnotations$/ }, () => ({ path: resolve(import.meta.dirname, 'frontend/scripts/screenshotAnnotations.ts') }))
  } }],
})
const browser = await chromium.launch({ channel: 'chromium', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1030, height: 1060 }, deviceScaleFactor: 1 })
  const html = `<!doctype html><html lang="de"><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;font:19px Arial,sans-serif;color:#414141;background:#eee}
    .site{position:absolute;inset:0;background:linear-gradient(110deg,#3b2114,#9c6540 48%,#382013);padding:60px 30px;color:white}
    .site h1{font-size:52px;max-width:900px;margin-top:55px}.navbar{margin:180px -30px 0;padding:30px;background:white;color:#e77918;font-size:26px;font-weight:bold}
    .scrim{position:fixed;inset:0;background:#0006}
    .modal{position:relative;width:750px;margin:28px auto;background:white;border-radius:56px;box-shadow:0 12px 50px #0003;overflow:hidden}
    header{height:80px;display:flex;align-items:center;justify-content:center;border-bottom:1px solid #e7e7e7;font-size:25px;font-weight:600;position:relative}
    .close{position:absolute;right:36px;border:0;background:none;font-size:32px;font-weight:300;color:#222;cursor:pointer}
    .body{padding:18px 36px 36px}.row{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin-bottom:18px}.field{display:flex;flex-direction:column;gap:7px}.field>label{font-weight:600;letter-spacing:.6px}
    select{width:100%;height:53px;border:1px solid #ccc;border-radius:30px;background:white;font:18px Arial;color:#626262;text-align:center;padding:0 25px;cursor:pointer}
    .wide{margin-bottom:18px}.stepper{height:47px;border:1px solid #ccc;border-radius:28px;display:flex;align-items:center;justify-content:space-between;padding:0 16px;color:#666}
    .stepper button{border:0;border-radius:50%;background:#ff921b;color:white;width:24px;height:24px;font-size:23px;line-height:20px;cursor:pointer}
    .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:13px;margin-top:21px}
    .tile{height:125px;border:1px solid #ccc;border-radius:9px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;text-align:center;line-height:1.2;cursor:pointer;letter-spacing:.6px;background:white}
    .tile .icon{font-size:30px;color:#111;line-height:30px}.tile svg{width:31px;height:31px;fill:none;stroke:#111;stroke-width:1.9}
    input[type=checkbox]{display:none}input:checked+.tile{border:2px solid #ff8c00;color:#343434}
    footer{padding:28px 44px 30px;display:flex;justify-content:space-between;align-items:center;border-radius:42px;box-shadow:0 -12px 28px #00000012}
    footer button{font:600 19px Arial;border:0;background:white;cursor:pointer;color:#444;padding:13px 15px}
    footer .apply{width:330px;height:56px;border-radius:32px;background:linear-gradient(90deg,#ff9d00,#f4871b);color:white;box-shadow:0 3px 4px #0002}
    .legend{position:relative;margin:20px auto;width:750px;padding:14px 22px;background:#fff;border-radius:14px;font:15px/1.5 Arial;color:#34444b}
    .legend b{display:block;color:#222;margin-bottom:2px}
  </style><div class="site"><h1>Schönes für Küche und Bad</h1><div class="navbar">WG-GESUCHT　 Angebote/Gesuche　　Mein Konto</div></div><div class="scrim"></div>
  <section class="modal" aria-label="Filter"><header>Filter<button class="close" aria-label="Schließen">×</button></header><div class="body">
    <div class="row"><div class="stepper"><button aria-label="Weniger Zimmer">−</button><span>min.　2</span><button aria-label="Mehr Zimmer">+</button></div><div class="stepper"><button aria-label="Maximum verringern">−</button><span>max.</span><button aria-label="Maximum erhöhen">+</button></div></div>
    <div class="row"><div class="field"><label for="furnished">Möbliert</label><select id="furnished"><option>Ja</option><option>Nein</option></select></div><div class="field"><label for="pets">Haustiere erlaubt</label><select id="pets"><option>Ja</option><option>Nein</option></select></div></div>
    <div class="field wide"><label for="since">Neue Angebote seit</label><select id="since"><option>egal</option></select></div>
    <div class="row"><div class="field"><label for="exchange">Tauschangebot</label><select id="exchange"><option>egal</option></select></div><div class="field"><label for="kitchen">Küche</label><select id="kitchen"><option>Ja</option><option>Nein</option></select></div></div>
    <div class="tiles">
      <div><input id="accessible" type="checkbox"><label class="tile" role="checkbox" aria-checked="false" tabindex="0" for="accessible"><span class="icon">♿</span><span>Barrierefrei</span></label></div>
      <div><input id="photos" type="checkbox"><label class="tile" role="checkbox" aria-checked="false" tabindex="0" for="photos"><span class="icon">▧</span><span>mit Fotos</span></label></div>
      <div><input id="garden" type="checkbox"><label class="tile" role="checkbox" aria-checked="false" tabindex="0" for="garden"><span class="icon">♧</span><span>Garten</span></label></div>
      <div><input id="balcony" type="checkbox" checked><label class="tile" id="balcony-tile" role="checkbox" aria-checked="true" tabindex="0" for="balcony"><svg viewBox="0 0 32 32"><path d="M7 29V13a9 9 0 0 1 18 0v16M16 4v24M7 15h18M4 23h24M4 29h24M10 23v6M22 23v6"/></svg><span>Balkon/Terrasse</span></label></div>
      <div><input id="video" type="checkbox"><label class="tile" role="checkbox" aria-checked="false" tabindex="0" for="video"><span class="icon">▣</span><span>Online-<br>Besichtigung<br>möglich</span></label></div>
      <div><input id="shared" type="checkbox"><label class="tile" role="checkbox" aria-checked="false" tabindex="0" for="shared"><span class="icon">♟♟</span><span>WG geeignet</span></label></div>
    </div></div><footer><button>Zurücksetzen</button><button class="apply">Anwenden</button></footer></section>
    <div class="legend"><b>Proposed annotation preview · local reproduction</b>Dark number labels and dashed outlines identify elements. They do not indicate selection.<br>The orange border on <strong>Balkon/Terrasse</strong> is the page’s actual selected styling.</div></html>`
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('https://localhost/annotation-preview')
  await page.evaluate(bundle.outputFiles[0].text)
  const evidence = await page.evaluate(async () => globalThis.__homeScoutScreenshotTagger.tag())
  await page.screenshot({ path: resolve(output, 'proposed-annotations.png'), fullPage: true })
  const tile = evidence.element_states.find(state => state.label === 'Balkon/Terrasse')
  if (!tile?.checked) throw new Error('Preview did not expose the selected native checkbox state')
  await writeFile(resolve(output, 'preview-evidence.json'), JSON.stringify({ previewOnly: true, selectedTile: tile, annotationLegend: evidence.annotation_legend }, null, 2))
  console.log(JSON.stringify({ previewOnly: true, image: resolve(output, 'proposed-annotations.png'), selected: tile.checked }))
} finally { await browser.close() }
