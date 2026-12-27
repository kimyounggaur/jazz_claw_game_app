"""Soft-body WebGL acceptance with actual plush GLBs, physical catches and accessibility.

After npm run build: CHROMIUM_EXECUTABLE=/path/to/chromium python tests/browser-soft-body.py
JAZZ_QA_SOURCE=1 serves source instead of dist. Chromium SwiftShader provides a
reproducible browser test; its timings do not represent physical phone FPS.
"""
import base64
import json
import math
import os
import subprocess
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeout

ROOT = Path(__file__).resolve().parents[1]
SERVE = ROOT if os.getenv('JAZZ_QA_SOURCE') else ROOT / 'dist'

class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(SERVE)))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{server.server_port}/'
stages = json.loads(subprocess.check_output([
    'node', '--input-type=module', '-e',
    "import {STAGES} from './src/music-theory/content.js'; console.log(JSON.stringify(STAGES))",
], cwd=ROOT, text=True))
species = ('bear', 'bunny', 'cat', 'penguin')
expr = "document.querySelector('#machine-3d-canvas').dataset"
qa_errors = {}
observer = """window.events = []; window.softTrace = []; window.softPictures = {}; window.softTakePictures = false;
for (const event of ['token-caught','answer-checked','stage-complete']) {
  document.addEventListener('music-theory:'+event, e=>{
    const d=document.querySelector('#machine-3d-canvas').dataset;
    window.events.push([event,e.detail,{handoff:d.handoff,softMode:d.softMode}]);
  });
}
window.addEventListener('DOMContentLoaded', ()=>{
  const canvas=document.querySelector('#machine-3d-canvas');
  new MutationObserver(()=>{
    const d=canvas.dataset;
    if (!d.softBody) return;
    let o={state: JSON.parse(d.clawPosition||'{}').state, handoff:d.handoff, species:d.species};
    for(const k of Object.keys(d)) if(k.startsWith('soft')) o[k]=d[k];
    const s=JSON.stringify(o);
    if(window.softTakePictures) {
      const phase=Number(d.softJawContacts)>0 && ['closing','lifting','returning'].includes(o.state) ? 'squeeze'
         : ['receiver','collect'].includes(o.handoff) ? 'release' : null;
      if(phase && !window.softPictures[phase]) {
        try {window.softPictures[phase]=canvas.toDataURL('image/png');} catch{}
      }
    }
    if(window.softTrace.at(-1)?.snapshot!==s) {
      window.softTrace.push({...o,snapshot:s});
      if(window.softTrace.length>3000)window.softTrace.shift();
    }
  }).observe(canvas,{attributes:true});
});"""

def wait(p, code, arg=None, timeout=90000):
    try:
        return p.wait_for_function(code, arg=arg, timeout=timeout)
    except PlaywrightTimeout:
        details=p.evaluate("""()=>{
          const c=document.querySelector('#machine-3d-canvas'),cab=document.querySelector('#cabinet');
          return {canvas:{...c.dataset},cabinet:{...cab.dataset},rect:cab.getBoundingClientRect().toJSON(),
                  visible:!document.hidden,status:document.querySelector('#machine-status')?.textContent}
        }""")
        print('WAIT TIMEOUT',code,arg,details,'errors:',qa_errors.get(id(p),[]),flush=True)
        raise

def metrics(p):
    return p.locator('#machine-3d-canvas').evaluate(
        "e=>Object.fromEntries(Object.entries(e.dataset).filter(([k])=>k.startsWith('soft')||['handoff','species','quality'].includes(k)))"
    )

def trace(p):
    return p.evaluate("softTrace.map(({snapshot,...f})=>f)")

def number(record, key):
    value = float(record[key])
    assert math.isfinite(value) and value >= 0, (key, record)
    return value

def snapshot(p, name):
    dst = os.getenv('JAZZ_SOFT_SCREENSHOTS')
    if dst:
        folder = Path(dst)
        folder.mkdir(parents=True, exist_ok=True)
        p.locator('#machine-3d-canvas').screenshot(path=str(folder / (name+'.png')))

def ready(p, i, mode=None):
    mission = stages[i]['missions'][0]
    wait(p, "document.querySelector('#cabinet').dataset.renderer==='3d'")
    wait(p, """([sp,count])=>{
        const d=document.querySelector('#machine-3d-canvas').dataset;
        return d.softBody==='pbd-lattice' && d.species===sp &&
               JSON.parse(d.hits||'[]').length===count &&
               (!d.transition || d.transition==='still') && Number(d.softBodies)>=count;
    }""", [species[i],len(mission['choices'])])
    if mode:
        wait(p, f"{expr}.softMode==='{mode}'")
    return mission

def quality(p, name):
    if not p.locator('#machine-options').evaluate('e=>e.open'):
        p.click('#machine-options summary')
    p.select_option('#quality-select', name)
    wait(p, f"{expr}.quality==='{name}' && {expr}.softQuality==='{name}'")
    wait(p, f"Number({expr}.softParticles)>0")
    wait(p,"document.querySelector('#quality-effective').textContent.includes('연체 물리')")
    return metrics(p)

def idle_sleep(p, name):
    wait(p, f"{expr}.softMode==='sleeping' && Number({expr}.softSleeping)>=Number({expr}.softBodies)",timeout=25000)
    before=metrics(p)
    p.wait_for_timeout(1200)
    after=metrics(p)
    assert after['softMode']=='sleeping' and after['softSteps']==before['softSteps'], (name,before,after)
    print(name,'PASS idle sleep, stopped at',after['softSteps'],'fixed steps',flush=True)

def catch_one(p, mission, slot):
    """Tap the rendered token's hit box, then the ordinary grab button; never the learning list."""
    expected = slot['expected']
    wanted = next(t for t in mission['choices'] if t['id']==expected)
    c=p.locator('#machine-3d-canvas')
    p.locator(f'[data-slot-id="{slot["id"]}"]').click()
    p.evaluate('softTrace=[];softPictures={};softTakePictures='+json.dumps(bool(os.getenv('JAZZ_SOFT_SCREENSHOTS'))))
    snapshot(p, mission['id']+'-rest')
    start=p.evaluate("events.filter(e=>e[0]==='token-caught').length")
    for _ in range(8):
        wait(p, f"id=>JSON.parse({expr}.hits||'[]').some(t=>t.tokenId===id)", expected)
        hit=next(t for t in json.loads(c.get_attribute('data-hits')) if t['tokenId']==expected)
        c.click(position={'x':hit['x'],'y':hit['y']})
        wait(p,"label=>document.querySelector('#machine-status').textContent.startsWith('집게 아래: '+label)",wanted['label'])
        p.locator('#grab-button').click()
        wait(p,"document.querySelector('#result-dialog').open || !document.querySelector('#grab-button').disabled")
        if p.evaluate("events.filter(e=>e[0]==='token-caught').length")>start:
            ev=p.evaluate("events.slice(-4)")
            assert any(e[0]=='token-caught' and e[1]['tokenId']==expected for e in ev), ev
            assert any(e[0]=='answer-checked' and e[1]['missionId']==mission['id'] and e[1]['correct'] and e[1]['inputMode']=='claw' for e in ev),ev
            caught=next(e for e in ev if e[0]=='token-caught' and e[1]['tokenId']==expected)
            if caught[2].get('softMode')!='reduced':
                assert caught[2].get('handoff')=='complete',caught
            if os.getenv('JAZZ_SOFT_SCREENSHOTS'):
                dst=Path(os.environ['JAZZ_SOFT_SCREENSHOTS'])
                for phase,data in p.evaluate('softPictures').items():
                    if data.startswith('data:image/png;base64,'):
                        (dst/(mission['id']+'-'+phase+'.png')).write_bytes(base64.b64decode(data.split(',',1)[1]))
                p.evaluate('softTakePictures=false')
            return trace(p),ev
    raise AssertionError(f"Failed all physical capture attempts for {expected}")

def physical_trace(frames, name):
    assert frames, name
    for k in ('softStrain','softDisplacement','softVertex','softSteps',
              'softParticles','softFloorContacts','softJawContacts','softJawHits','softFloorHits'):
        for d in frames:
            if k in d:
                number(d,k)
    held = [f for f in frames if f.get('state') in ('closing','lifting','returning')]
    assert held, (name, {f.get('state') for f in frames})
    assert any(number(f,'softSteps')>0 for f in held), (name,held[-3:])
    assert any(number(f,'softJawContacts')>0 for f in held), (name,held[-3:])
    assert max(number(f,'softJawHits') for f in frames)>0
    assert max(number(f,'softFloorHits') for f in frames)>0
    assert max(number(f,'softStrain') for f in held)>.0001
    assert max(number(f,'softDisplacement') for f in held)>.0005
    # Diagnostics evaluate the same deformer fed to the original GLB shader;
    # actual vertices must change rather than just translate a rigid group.
    assert max(number(f,'softVertex') for f in held)>.0005
    assert max(number(f,'softVertex') for f in frames)<.3
    assert len({f.get('softVertex') for f in held})>1, (name,held[-3:])
    phases={f.get('handoff') for f in frames}
    print(name, 'deformation m:', round(max(number(f,'softVertex') for f in held),5),
          'strain:', round(max(number(f,'softStrain') for f in held),5),
          'floor/jaw hist:', max(number(f,'softFloorHits') for f in frames),
          max(number(f,'softJawHits') for f in frames), 'handoffs:', sorted(phases),flush=True)
    assert 'chute' in phases and 'receiver' in phases and 'complete' in phases, (name,phases)
    # Jaw constraints must stop applying after release, and deformation is
    # not a fixed squash value. Unit tests cover strict elastic recovery.
    released=[f for f in frames if f.get('handoff') in ('receiver','collect','complete')]
    assert released and any(number(f,'softJawContacts')==0 for f in released)

def new_page(browser, reduce=False, all_stages=False):
    ctx=browser.new_context(viewport={'width':390,'height':844},device_scale_factor=1,
                            is_mobile=True,has_touch=True,
                            reduced_motion='reduce' if reduce else 'no-preference')
    p=ctx.new_page()
    errors=[]; failed=[]
    qa_errors[id(p)]=errors
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('console', lambda m: errors.append(m.text) if m.type=='error' else None)
    p.on('response', lambda r: failed.append((r.status,r.url)) if r.status>=400 else None)
    # Separate disposable QA context; pre-complete stage progress using valid
    # curriculum IDs solely to reach all four plush species without replaying
    # the pre-existing 25-mission suite. Nothing touches the user's records.
    if all_stages:
        progress={'version':1,'completed':{s['id']:[m['id'] for m in s['missions']] for s in stages},'muted':True,'recentStage':None,'recentMission':None}
        p.add_init_script("localStorage.setItem('music-theory:progress:v1',"+json.dumps(json.dumps(progress))+");")
    p.add_init_script(observer)
    p.goto(url)
    return ctx,p,errors,failed


def gpu_instance_proof(browser):
    """Show that the actual GLB vertices move in the GPU, independently per
    instance, rather than relying solely on the renderer's debug metrics.

    Render two copies of the original bear torso. A known isolated cage
    compression on the left must shrink only its silhouette; the unchanged
    right instance must have the exact same alpha mask.
    """
    p=browser.new_page(viewport={'width':420,'height':240})
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    p.route(url+'soft-cage-render.html',lambda r:r.fulfill(
        content_type='text/html',body='<!doctype html><script type="importmap">{"imports":{"three":"/vendor/three/three.module.min.js","three/addons/":"/vendor/three/addons/"}}</script>'))
    p.goto(url+'soft-cage-render.html')
    result=p.evaluate("""async ()=>{
      const T=await import('three');
      const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
      const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
      const {createPlushDeformer}=await import('/src/music-theory/plush-deformer.js');
      const model=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/assets/3d/bear.glb');
      const root=model.scene;root.updateMatrixWorld(true);
      let core;
      root.traverse(o=>{if(o.isMesh&&o.name.startsWith('Core')&&o.material.name.startsWith('Boucle'))core=o});
      if(!core)throw Error('Original plush torso missing');
      const bound=new T.Box3().setFromObject(root);
      const min=bound.min.toArray(),max=bound.max.toArray(),center=bound.getCenter(new T.Vector3());
      const dims=[2,2,2],rest=[];
      for(let z=0;z<2;z++)for(let y=0;y<2;y++)for(let x=0;x<2;x++)
        rest.push(x?max[0]:min[0],y?max[1]:min[1],z?max[2]:min[2]);
      const body={min,max,dimensions:dims,rest:new Float32Array(rest),positions:new Float32Array(rest)};
      const d=createPlushDeformer();d.configure(body);
      const mesh=new T.InstancedMesh(core.geometry,core.material,2);
      const binding=d.bindMesh(mesh,core,root,0,{instanced:true});
      binding.slots.setX(0,0);binding.slots.setX(1,1);binding.slots.needsUpdate=true;
      const left=new T.Matrix4().makeTranslation(-.18,0,0).multiply(core.matrixWorld);
      const right=new T.Matrix4().makeTranslation(.18,0,0).multiply(core.matrixWorld);
      mesh.setMatrixAt(0,left);mesh.setMatrixAt(1,right);mesh.instanceMatrix.needsUpdate=true;
      if(core.morphTargetInfluences?.length){mesh.setMorphAt(0,core);mesh.setMorphAt(1,core);mesh.morphTexture.needsUpdate=true;}
      mesh.frustumCulled=false;
      const scene=new T.Scene();
      scene.add(mesh,new T.HemisphereLight(0xffffff,0xffffff,3));
      // Also compile the custom depth program used by high quality shadows.
      // Three can log a compile failure without throwing a page exception.
      mesh.castShadow=true;
      const sunlight=new T.DirectionalLight(0xffffff,1);
      sunlight.position.set(.6,1,.6);sunlight.castShadow=true;
      sunlight.shadow.mapSize.set(128,128);
      scene.add(sunlight,sunlight.target);
      const camera=new T.OrthographicCamera(-.4,.4,.2,-.2,.01,10);
      camera.position.set(0,center.y,2);camera.lookAt(0,center.y,0);
      const W=320,H=160,renderer=new T.WebGLRenderer({antialias:false,alpha:true});
      renderer.shadowMap.enabled=true;renderer.setClearColor(0x000000,0);
      const target=new T.WebGLRenderTarget(W,H),pixels=new Uint8Array(W*H*4);
      function frame() {
        d.flush();renderer.setRenderTarget(target);renderer.render(scene,camera);
        renderer.readRenderTargetPixels(target,0,0,W,H,pixels);
        const sides=[{lo:W,hi:0,count:0},{lo:W,hi:0,count:0}],mask=[];
        for(let y=0;y<H;y++)for(let x=0;x<W;x++){
          const on=pixels[(y*W+x)*4+3]>127;
          if(x>=W/2)mask.push(on);
          if(on){let s=sides[x<W/2?0:1];s.lo=Math.min(s.lo,x);s.hi=Math.max(s.hi,x);s.count++}
        }
        return {sides:sides.map(({lo,hi,count})=>({width:hi-lo+1,count})),mask};
      }
      d.update(0,body);d.update(1,body);
      const baseline=frame();
      for(let i=0;i<body.positions.length;i+=3)body.positions[i]=center.x+(body.rest[i]-center.x)*.56;
      d.update(0,body);
      const squashed=frame();
      d.clear(0);
      const restored=frame();
      binding.dispose();mesh.dispose();d.dispose();target.dispose();renderer.dispose();
      return {baseline:baseline.sides,squashed:squashed.sides,restored:restored.sides,
              unchanged:squashed.mask.every((v,i)=>v===baseline.mask[i])};
    }""")
    assert not errors,errors
    assert result['baseline'][0]['width']>15 and result['baseline'][0]['count']>100,result
    assert result['squashed'][0]['width'] < result['baseline'][0]['width']*.8,result
    assert result['squashed'][0]['count'] < result['baseline'][0]['count']*.85,result
    assert result['unchanged'] and result['squashed'][1]==result['baseline'][1],result
    assert result['restored']==result['baseline'],result
    print('PASS actual GLB vertex shader/independent instance deformation:', result, flush=True)
    p.close()


try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),args=[
            '--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader',
            '--enable-unsafe-swiftshader','--disable-dev-shm-usage',
        ])
        gpu_instance_proof(browser)
        ctx,p,errors,failed=new_page(browser,all_stages=True)
        p.click('#start-button')
        mission=ready(p,0)
        low=quality(p,'low')
        high=quality(p,'high')
        mid=quality(p,'medium')
        assert number(low,'softParticles')==4*12 and number(mid,'softParticles')==4*36 and number(high,'softParticles')==4*80,(low,mid,high)
        print('quality particles low/medium/high:',low['softParticles'],mid['softParticles'],high['softParticles'],flush=True)
        wait(p,f"Number({expr}.softFloorHits)>0")
        idle_sleep(p,'bear medium')
        frames,ev=catch_one(p,mission,mission['slots'][0])
        physical_trace(frames,'bear medium')
        p.wait_for_selector('#result-dialog[open]')
        p.click('#result-next')
        wait(p,"document.querySelector('#prompt').textContent==="+json.dumps(stages[0]['missions'][1]['prompt']))
        wait(p,"document.querySelector('#cabinet').dataset.renderer==='3d'")
        idle_sleep(p,'after first capture / next round')
        p.click('#stage-back')
        # Normal speed test on each other species' original GLB with a real
        # capture. The low profile exercises the mobile simulation budget.
        for i in range(1,4):
            p.locator('.stage-card').nth(i).click()
            mission=ready(p,i)
            quality(p,'low')
            frames,ev=catch_one(p,mission,mission['slots'][0])
            physical_trace(frames,species[i]+' low')
            if len([x for x in mission['slots'] if not x.get('initial')])==1:
                p.wait_for_selector('#result-dialog[open]')
                p.click('#result-next')
            p.click('#stage-back')
        # Context loss must not block existing accessible 2D curriculum.
        p.locator('.stage-card').first.click()
        mission=ready(p,0)
        p.locator('#machine-3d-canvas').evaluate("el=>el.dispatchEvent(new Event('webglcontextlost',{cancelable:true}))")
        wait(p,"document.querySelector('#cabinet').dataset.renderer==='2d'")
        p.click('#list-toggle')
        p.locator(f'[data-token-id="{mission["slots"][0]["expected"]}"]').click()
        p.wait_for_selector('#result-dialog[open]')
        assert p.evaluate("events.some(e=>e[0]==='answer-checked'&&e[1].missionId==='jc-cmaj7'&&e[1].correct&&e[1].inputMode!=='claw')")
        assert not errors,errors
        assert not failed,failed
        ctx.close()
        print('PASS normal: all four plushes, physical jaw/floor contacts, deformation, handoff, quality, 2D fallback',flush=True)
        ctx,p,errors,failed=new_page(browser,reduce=True)
        p.click('#start-button')
        mission=ready(p,0,'reduced')
        frames,ev=catch_one(p,mission,mission['slots'][0])
        p.wait_for_selector('#result-dialog[open]')
        assert all(f.get('handoff') not in ('chute','receiver','collect') for f in frames),frames[-3:]
        assert not errors,errors
        assert not failed,failed
        ctx.close()
        browser.close()
        print('PASS reduced motion: immediate physical curriculum path retained without longer prize motion',flush=True)
finally:
    server.shutdown()
