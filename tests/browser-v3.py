"""v3 real WebGL acceptance: physical catches for every required slot in all 25 missions.
This uses SwiftShader and reduced-motion for reproducibility, not a mobile device benchmark.
Run after npm run build with Chromium + Python Playwright.
"""
import json,os,subprocess,threading,time
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(ROOT/'dist')))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
stages=json.loads(subprocess.check_output(['node','--input-type=module','-e',"import {STAGES} from './src/music-theory/content.js';console.log(JSON.stringify(STAGES))"],cwd=ROOT,text=True))
def wait_js(p,expr,arg=None,timeout=90000):
    return p.wait_for_function(expr,arg=arg,timeout=timeout)
def ready(p):
    wait_js(p,"document.querySelector('#cabinet').dataset.renderer==='3d'")
    wait_js(p,"document.querySelector('#machine-3d-canvas').dataset.targetAsset==='original'")
def point(p,tok):
    wait_js(p,"id=>JSON.parse(document.querySelector('#machine-3d-canvas').dataset.hits||'[]').some(x=>x.tokenId===id)",tok)
    return next(v for v in json.loads(p.locator('#machine-3d-canvas').get_attribute('data-hits')) if v['tokenId']==tok)
def capture(p,mission,slot):
    c=p.locator('#machine-3d-canvas')
    expected=slot['expected'];wanted=next(t for t in mission['choices'] if t['id']==expected)
    p.locator(f'[data-slot-id="{slot["id"]}"]').click()
    count=p.evaluate("events.filter(e=>e[0]==='token-caught').length")
    for attempt in range(10):
        pos=point(p,expected)
        c.click(position={'x':pos['x'],'y':pos['y']})
        wait_js(p,"label=>document.querySelector('#machine-status').textContent.startsWith('집게 아래: '+label)",wanted['label'])
        p.locator('#grab-button').click()
        wait_js(p,"document.querySelector('#result-dialog').open || !document.querySelector('#grab-button').disabled")
        n=p.evaluate("events.filter(e=>e[0]==='token-caught').length")
        if n>count:
            ev=p.evaluate("events.slice(-3)")
            assert any(e[0]=='token-caught' and e[1]['tokenId']==expected for e in ev),ev
            assert any(e[0]=='answer-checked' and e[1]['correct'] and e[1]['inputMode']=='claw' for e in ev),ev
            return
    raise AssertionError(f'Could not physically catch {expected} in {mission["id"]}')
def snap(p,name):
    root=os.getenv('JAZZ_QA_SCREENSHOTS')
    if root:
        d=Path(root);d.mkdir(parents=True,exist_ok=True);p.screenshot(path=str(d/(name+'.png')),full_page=True)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),args=['--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'])
    ctx=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,device_scale_factor=1,reduced_motion='reduce')
    p=ctx.new_page();errors=[];failed=[];urls=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('response',lambda r:failed.append((r.status,r.url)) if r.status>=400 else urls.append(r.url))
    p.add_init_script("""window.events=[];for(const n of ['token-caught','answer-checked','stage-complete'])document.addEventListener('music-theory:'+n,e=>events.push([n,e.detail]));""")
    p.goto(url)
    p.wait_for_selector('.stage-card');p.wait_for_timeout(200)
    assert not any('/vendor/' in u or '.glb' in u for u in urls)
    p.click('#start-button');ready(p)
    c=p.locator('#machine-3d-canvas');wait_js(p,"document.querySelector('#machine-3d-canvas').dataset.rigClips==='8'")
    # Real lounge, direct model controls and quality settings.
    p.locator('#machine-options summary').click();p.select_option('#quality-select','low')
    wait_js(p,"document.querySelector('#machine-3d-canvas').dataset.quality==='low'")
    p.click('#view-room')
    wait_js(p,"document.querySelector('#machine-3d-canvas').dataset.loungeReady==='true' && Number(document.querySelector('#machine-3d-canvas').dataset.loungeAssets)>=10")
    snap(p,'lounge')
    p.locator('#machine-options summary').click();p.click('#view-controls')
    wait_js(p,"JSON.parse(document.querySelector('#machine-3d-canvas').dataset.controls||'[]').length===2")
    snap(p,'controls')
    controls=json.loads(c.get_attribute('data-controls'));grab=next(x for x in controls if x['type']=='grab')
    c.click(position={'x':grab['x'],'y':grab['y']})
    wait_js(p,"document.querySelector('#feedback').textContent.includes('집게가 놓쳤어요')")
    wait_js(p,"!document.querySelector('#grab-button').disabled")
    assert not p.evaluate("events.filter(e=>e[0]==='answer-checked').length")
    p.locator('#machine-options summary').click();p.click('#camera-reset');p.locator('#machine-options summary').click()
    # Original authored Catch.B visual demo must not alter curriculum.
    p.locator('#machine-options summary').click();p.click('#demo-button')
    wait_js(p,"document.querySelector('#machine-3d-canvas').dataset.demo==='playing'")
    snap(p,'demo')
    wait_js(p,"document.querySelector('#machine-3d-canvas').dataset.demo==='idle'")
    wait_js(p,"!document.querySelector('#grab-button').disabled")
    assert not p.evaluate("events.filter(e=>e[0]==='answer-checked').length")
    count=0;slots=0
    for i,stage in enumerate(stages):
        if i:p.locator('.stage-card').nth(i).click()
        for m in stage['missions']:
            ready(p)
            assert p.locator('#prompt').inner_text()==m['prompt']
            for slot in m['slots']:
                if slot.get('initial'):continue
                capture(p,m,slot);slots+=1
            p.wait_for_selector('#result-dialog[open]')
            assert p.locator('#result-next').is_visible()
            if count==0:
                wait_js(p,"document.querySelector('#piano-3d').dataset.asset==='studio-keys.glb' && document.querySelector('#piano-3d').dataset.keys==='29'")
                snap(p,'piano')
            p.click('#result-next');count+=1
            print('physical mission',m['id'],'completed',count,flush=True)
        p.wait_for_selector('#stage-map')
    assert count==25 and p.evaluate("events.filter(e=>e[0]==='stage-complete').length")==4
    # Save/read and original character + blank and accessory models.
    p.click('#open-collection')
    wait_js(p,"document.querySelector('#collection-3d').dataset.asset==='players.glb'")
    snap(p,'collection')
    for species in ['bear','bunny','cat','penguin']:
        p.select_option('#collection-species',species)
        wait_js(p,"s=>document.querySelector('#collection-3d').dataset.species===s",species)
        if species!='bear':
            p.uncheck('#collection-accessory')
            wait_js(p,"document.querySelector('#collection-3d').dataset.accessory==='false'")
            p.check('#collection-accessory')
            wait_js(p,"document.querySelector('#collection-3d').dataset.accessory==='true'")
    p.click('#collection-close')
    p.reload()
    assert p.locator('.stage-card.complete').count()==4
    assert p.evaluate("JSON.parse(localStorage.getItem('jazz-claw:collection:v1')).items.length")>0
    assert p.evaluate("localStorage.getItem('jazz-claw:quality:v1')")== 'low'
    p.locator('.stage-card').first.click();ready(p)
    wait_js(p,"document.querySelector('#rack-3d').dataset.asset==='chord-rack.glb'")
    for w,h in [(320,640),(360,800),(390,844),(430,932),(768,1024),(844,390),(1280,800)]:
        p.set_viewport_size({'width':w,'height':h});p.wait_for_timeout(80)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),(w,h)
        assert p.locator('[data-dir=left]').bounding_box()['width']>=44
        assert p.locator('#grab-button').bounding_box()['height']>=44
    assert not errors,errors
    assert not failed,failed
    print(f'PASS v3: {count} missions / {slots} required slots via physical claw; room, direct grab, original demo, piano, gallery, 7 layouts, persistent collection and quality',flush=True)
    ctx.close();browser.close()
server.shutdown()
