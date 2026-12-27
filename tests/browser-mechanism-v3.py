"""Normal-motion mobile WebGL: authored mechanism, real touch pinch, handoff and judging.
Run after npm run build; optional CHROMIUM_EXECUTABLE environment override.
"""
from playwright.sync_api import sync_playwright
import json,os,threading
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from functools import partial
class Handler(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=str(Path(__file__).resolve().parents[1]/"dist")))
threading.Thread(target=server.serve_forever,daemon=True).start()
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),args=['--no-sandbox','--enable-unsafe-swiftshader','--use-angle=swiftshader','--disable-dev-shm-usage'])
 ctx=b.new_context(viewport={'width':390,'height':844},is_mobile=True,device_scale_factor=1,has_touch=True,reduced_motion='no-preference')
 q=ctx.new_page();errs=[];q.on('pageerror',lambda e:errs.append(str(e)))
 q.add_init_script("""window.events=[];for(const n of ['token-caught','answer-checked'])document.addEventListener('music-theory:'+n,e=>events.push([n,e.detail]));window.handoffs=[];window.addEventListener('DOMContentLoaded',()=>{const c=document.querySelector('#machine-3d-canvas');new MutationObserver(()=>{if(window.handoffs.at(-1)!==c.dataset.handoff)window.handoffs.push(c.dataset.handoff)}).observe(c,{attributes:true,attributeFilter:['data-handoff']})});""")
 q.goto(f'http://127.0.0.1:{server.server_port}/');q.click('#start-button')
 wait=lambda x,arg=None:q.wait_for_function(x,arg=arg,timeout=100000)
 expr="document.querySelector('#machine-3d-canvas').dataset"
 pause=lambda:q.wait_for_timeout(500)
 c=q.locator('#machine-3d-canvas');dt=lambda:c.evaluate("e=>({...e.dataset})")
 option=lambda:q.click('#machine-options summary') if not q.locator('#machine-options').evaluate("e=>e.open") else None
 def view(name):
  option();q.click('#view-'+name);wait(expr+".view==='"+name+"' && "+expr+".transition==='still'")
 def quality(name):
  option();q.select_option('#quality-select',name);wait(expr+".quality==='"+name+"'")
 wait("document.querySelector('#cabinet').dataset.renderer==='3d'")
 wait("JSON.parse("+expr+".hits||'[]').length===4 && "+expr+".transition==='still' && "+expr+".loungeReady==='true'")
 print('initial',dt(),flush=True)
 quality('high');pause();print('high quality',dt()['quality'],dt()['triangles'],flush=True)
 quality('medium');view('room');print('room',dt()['loungeAssets'],flush=True)
 view('controls');q.wait_for_timeout(400)
 j=next(x for x in json.loads(dt()['controls']) if x['type']=='joystick')
 before=json.loads(dt()['clawPosition']);c.scroll_into_view_if_needed();r=c.bounding_box();x=r['x']+j['x'];y=r['y']+j['y']
 q.mouse.move(x,y);q.mouse.down();q.mouse.move(x+30,y,steps=4);q.wait_for_timeout(900);q.mouse.up();pause()
 after=json.loads(dt()['clawPosition']);print('joystick',before,after,flush=True);assert after['x']>before['x']+1,(before,after)
 view('cabinet')
 c.scroll_into_view_if_needed();r=c.bounding_box()
 before=json.loads(dt()['cameraPose']);x=r['x']+r['width']*.49;y=r['y']+r['height']*.24
 q.mouse.move(x,y);q.mouse.down();q.mouse.move(x+50,y+18,steps=5);q.mouse.up();pause()
 after=json.loads(dt()['cameraPose']);print('orbit',before,after,flush=True);assert after['yaw']>before['yaw']+.05
 client=ctx.new_cdp_session(q)
 before=json.loads(dt()['cameraPose'])
 x=r['x']+r['width']*.49;y=r['y']+r['height']*.36
 def touch(kind,pts):
  client.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':[{'x':a,'y':b,'id':i+1} for i,(a,b) in enumerate(pts)]})
 touch('touchStart',[(x-25,y),(x+25,y)]);touch('touchMove',[(x-45,y),(x+45,y)]);pause();touch('touchEnd',[]);pause()
 after=json.loads(dt()['cameraPose']);print('pinch',before,after,flush=True);assert after['span']<before['span']-.02
 view('cabinet');pause();c.scroll_into_view_if_needed();
 for attempt in range(8):
  h=json.loads(dt()['hits']);target=next(a for a in h if a['label']=='B')
  c.click(position={'x':target['x'],'y':target['y']});wait("document.querySelector('#machine-status').textContent.startsWith('집게 아래: B')")
  q.click('#grab-button')
  wait("document.querySelector('#result-dialog').open || !document.querySelector('#grab-button').disabled")
  if q.locator('#result-dialog').evaluate("e=>e.open"):break
 print('handoff',q.evaluate('handoffs'),'events',q.evaluate('events'),flush=True)
 assert 'receiver' in q.evaluate('handoffs') and 'complete' in q.evaluate('handoffs')
 assert 'chute' in q.evaluate('handoffs')
 assert q.evaluate("events.some(e=>e[0]==='answer-checked'&&e[1].correct&&e[1].inputMode==='claw')")
 assert not errs,errs
 print('PASS',flush=True);b.close()

server.shutdown()
