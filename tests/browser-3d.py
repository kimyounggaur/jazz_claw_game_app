"""WebGL integration check with local assets, actual pointer hit and all lessons.
Chromium software WebGL via SwiftShader checks rendering correctness, not device FPS."""
import json, os, subprocess, threading, time
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(ROOT/'dist')))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
stages=json.loads(subprocess.check_output(['node','--input-type=module','-e',"import {STAGES} from './src/music-theory/content.js'; console.log(JSON.stringify(STAGES))"],cwd=ROOT,text=True))
def setup(browser,**options):
    ctx=browser.new_context(**options)
    page=ctx.new_page();errors=[];failed=[];urls=[]
    page.on('pageerror',lambda ex:errors.append(str(ex)))
    page.on('response',lambda r:failed.append((r.status,r.url)) if r.status>=400 else urls.append(r.url))
    page.add_init_script("""window.qaEvents=[]; for (const name of ['token-caught','answer-checked','stage-complete','mission-open']) document.addEventListener('music-theory:'+name,e=>qaEvents.push([name,e.detail]));""")
    return ctx,page,errors,failed,urls
def ready(p):
    p.wait_for_function("document.querySelector('#cabinet').dataset.renderer==='3d'",timeout=60000)
    p.locator('#machine-3d-canvas').wait_for(state='visible')
def ready_hits(p,count):
    p.wait_for_function("""count => { try { const h=JSON.parse(document.querySelector('#machine-3d-canvas').dataset.hits||'[]'); return h.length===count; } catch{return false;} }""",arg=count,timeout=60000)
    return json.loads(p.locator('#machine-3d-canvas').get_attribute('data-hits'))
def solve_list(page,mission):
    if page.locator('#token-list').is_hidden():page.click('#list-toggle')
    for slot in mission['slots']:
        if slot.get('initial'):continue
        page.locator(f'[data-slot-id="{slot["id"]}"]').click()
        page.locator(f'[data-token-id="{slot["expected"]}"]').click()
    page.wait_for_selector('#result-dialog[open]')
    assert page.locator('#result-next').is_visible()
    page.click('#result-next')
def screenshot(p,name):
    if os.getenv('JAZZ_QA_SCREENSHOTS'):
        dst=Path(os.environ['JAZZ_QA_SCREENSHOTS']);dst.mkdir(parents=True,exist_ok=True)
        p.screenshot(path=str(dst/(name+'.png')),full_page=True)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),args=['--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'])
    ctx,page,errors,failed,urls=setup(browser,viewport={'width':390,'height':844},device_scale_factor=1,is_mobile=True,has_touch=True,reduced_motion='reduce')
    page.goto(url)
    # Lazy loader should not fetch 3D runtime or geometry on home.
    page.wait_for_selector('.stage-card');page.wait_for_timeout(200)
    assert not any('/vendor/' in u or '.glb' in u for u in urls),urls
    screenshot(page,'home-390')
    page.click('#start-button')
    ready(page)
    h=ready_hits(page,len(stages[0]['missions'][0]['choices']))
    print('first hits:',h,'triangles:',page.locator('#machine-3d-canvas').get_attribute('data-triangles'),'draw calls:',page.locator('#machine-3d-canvas').get_attribute('data-draw-calls'),flush=True)
    screenshot(page,'stage0-390')
    c=page.locator('#machine-3d-canvas')
    # Press at empty home position, should record physical miss but no answer.
    page.click('#grab-button')
    page.wait_for_function("document.querySelector('#feedback').textContent.includes('집게가 놓쳤어요')",timeout=90000)
    assert not page.evaluate("qaEvents.filter(e=>e[0]==='answer-checked'||e[0]==='token-caught').length")
    page.wait_for_function("!document.querySelector('#grab-button').disabled",timeout=10000)
    # Use screen-space projection published by renderer for actual hit testing.
    mission=stages[0]['missions'][0]
    wanted=next(v for v in mission['choices'] if v['id']==mission['slots'][0]['expected'])
    for i in range(5):
        h=ready_hits(page,len(mission['choices']))
        hit=next(v for v in h if v.get('id')==wanted['id'] or v.get('label')==wanted['label'] or v.get('tokenId')==wanted['id'])
        x=hit.get('cx',hit.get('screenX',hit.get('px',hit.get('x'))));y=hit.get('cy',hit.get('screenY',hit.get('py',hit.get('y'))))
        c.click(position={'x':x,'y':y})
        page.wait_for_function("label => document.querySelector('#machine-status').textContent.startsWith('집게 아래: '+label)",arg=wanted['label'],timeout=45000)
        page.wait_for_timeout(650)
        page.click('#grab-button')
        page.wait_for_function("document.querySelector('#result-dialog').open || !document.querySelector('#grab-button').disabled",timeout=90000)
        if page.locator('#result-dialog').evaluate('e=>e.open'):break
    assert page.locator('#result-dialog').evaluate('e=>e.open')
    evt=page.evaluate("qaEvents.filter(e=>e[0]==='answer-checked'||e[0]==='token-caught')")
    assert len(evt)==2 and evt[0][0]=='token-caught' and evt[1][1]['correct'] and evt[1][1]['inputMode']=='claw',evt
    page.click('#result-next')
    n=1
    for i,stage in enumerate(stages):
        if i:page.locator('.stage-card').nth(i).click()
        for mission in stage['missions'][1 if i==0 else 0:]:
            ready(page);hits=ready_hits(page,len(mission['choices']))
            if mission==stage['missions'][0] or len(mission['choices'])==8:screenshot(page,f"{mission['id']}-390")
            assert mission['prompt']==page.locator('#prompt').inner_text()
            print('WebGL mission',mission['id'],len(hits),'choices',flush=True)
            solve_list(page,mission);n+=1
        page.wait_for_selector('#stage-map')
    assert n==25
    assert page.evaluate("qaEvents.filter(e=>e[0]==='stage-complete').length")==4
    page.reload();page.wait_for_selector('.stage-card');assert page.locator('.stage-card.complete').count()==4
    page.locator('.stage-card').nth(0).click()
    ready(page)
    for w,h in [(320,640),(360,800),(390,844),(430,932),(768,1024),(844,390),(1280,800)]:
        page.set_viewport_size({'width':w,'height':h})
        page.wait_for_timeout(250);ready(page)
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),(w,h)
        assert page.locator('[data-dir="left"]').bounding_box()['width']>=44,(w,h)
        assert page.locator('#grab-button').bounding_box()['height']>=44,(w,h)
        sizes=page.locator('#machine-3d-canvas').evaluate("e=>({w:e.width,h:e.height,cw:e.clientWidth,ch:e.clientHeight})")
        assert sizes['w']<=max(sizes['cw']*2.05,4) and sizes['h']<=max(sizes['ch']*2.05,4),sizes
        screenshot(page,f'layout-{w}x{h}')
    # Manual switching preserves state and retries lost contexts.
    page.locator('#machine-view-toggle').click()
    page.wait_for_function("document.querySelector('#cabinet').dataset.renderer==='2d'")
    page.locator('#machine-view-toggle').click()
    ready(page)
    page.locator('#machine-3d-canvas').evaluate("el=>el.dispatchEvent(new Event('webglcontextlost',{cancelable:true}))")
    page.wait_for_function("document.querySelector('#cabinet').dataset.renderer==='2d'")
    page.locator('#machine-view-toggle').click()
    ready(page)
    assert not errors,errors
    assert not failed,failed
    print('PASS: 25 missions / 4 stages, real WebGL capture and miss, retained progress, 7 viewports, bounded canvas, initial lazy load',flush=True)
    ctx.close()
    # Explicit 2D preference, failed 3D resource fallback and WebGL unavailability.
    for mode in ['explicit','failed-load','no-webgl']:
        ctx,page,errors,failed,urls=setup(browser,viewport={'width':320,'height':640},is_mobile=True,has_touch=True)
        if mode=='failed-load':page.route('**/assets/3d/*.glb',lambda route:route.abort())
        if mode=='no-webgl':page.add_init_script("""let orig=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t,...a){return /webgl/.test(t)?null:orig.call(this,t,...a)}""")
        page.goto(url+('?view=2d' if mode=='explicit' else ''))
        page.click('#start-button')
        page.wait_for_function("document.querySelector('#cabinet').dataset.renderer==='2d'",timeout=30000)
        page.locator('#machine-canvas').wait_for(state='visible')
        solve_list(page,stages[0]['missions'][0])
        assert not errors,errors
        print('PASS fallback',mode,flush=True);ctx.close()
    browser.close()
server.shutdown()
