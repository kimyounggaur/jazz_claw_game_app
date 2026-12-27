"""Decode the 16 full-remaster GLBs and inspect their runtime metadata with Three.js.

This test serves the source tree, uses Chromium and the vendored GLTFLoader
with meshopt decoding, and checks independently of the app integration.
Run with CHROMIUM_EXECUTABLE=/path/to/chromium python tests/browser-assets-v3.py.
"""
import json
import os
import threading
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(ROOT)))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/'
stats=json.loads((ROOT/'assets/3d/stats-v3.json').read_text())
assert len(stats)==16
assert sum(x['bytes'] for x in stats) < 5_000_000
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'),args=['--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'])
    page=browser.new_page(viewport={'width':700,'height':540})
    page.route(url+'asset-qa.html',lambda r:r.fulfill(body='''<!doctype html><html><head><script type="importmap">{"imports":{"three":"/vendor/three/three.module.min.js","three/addons/":"/vendor/three/addons/"}}</script></head><body></body></html>''',content_type='text/html'))
    page.goto(url+'asset-qa.html')
    page.evaluate("""async () => {
       const T=await import('three');const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
       window.T=T;window.loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);window.models={};
       window.renderer=new T.WebGLRenderer({antialias:true});renderer.setSize(680,520);renderer.setClearColor('#17262b');document.body.style.margin='0';document.body.appendChild(renderer.domElement);
    }""")
    results=[]
    for s in stats:
        assert (ROOT/'assets/3d'/s['file']).stat().st_size==s['bytes']
        result=page.evaluate("""async file => {
            const gltf=await loader.loadAsync('/assets/3d/'+file);
            models[file]=gltf;let tris=0,names=[],midi=[],slots=[],mount=[],morphs=0;
            gltf.scene.traverse(o=>{
                names.push(o.name);
                if(o.isMesh){
                    const g=o.geometry;
                    tris+=(g.index?.count??g.attributes.position.count)/3;
                    if(g.morphAttributes.position?.length)morphs++;
                    if(!Array.from(g.attributes.position.array).every(Number.isFinite))throw Error(file+': nonfinite vertex');
                }
                if(Number.isInteger(o.userData.midi))midi.push(o.userData.midi);
                if(Number.isInteger(o.userData.slot))slots.push(o.userData.slot);
                if(o.userData.mountSpecies)mount.push(o.userData);
            });
            const box=new T.Box3().setFromObject(gltf.scene);const dimensions=box.getSize(new T.Vector3()).toArray();const animations=gltf.animations.map(a=>({name:a.name,duration:a.duration,tracks:a.tracks.length}));
            return {file,tris,dimensions,names,midi,slots,mount,morphs,animations,min:box.min.toArray(),max:box.max.toArray()};
        }""",s['file'])
        assert result['tris']==s['triangles'],(result,s)
        assert all(x>0 and x<20 for x in result['dimensions']),result
        assert [a['name'] for a in result['animations']]==s['animations']
        if s['file']=='lounge.glb':
            for i in range(1,11): assert any(n.startswith(f'R{i:02}_') for n in result['names']),result
            assert not any(n.startswith('Gantry') or n.startswith('T03_') for n in result['names'])
        if s['file']=='studio-keys.glb':
            assert sorted(result['midi'])==list(range(53,82))
            assert result['animations'][0]['tracks']==4
        if s['file'].endswith('-rack.glb'):
            n={'chord-rack.glb':4,'tension-rack.glb':2,'voice-rack.glb':6,'cadence-rack.glb':3}[s['file']]
            assert sorted(result['slots'])==list(range(1,n+1))
        if s['file']=='first-chord.glb':
            assert result['animations'][0]['tracks']>=18 and result['morphs']>0,result
            # Exercise the authored clip through the real Three.js animation mixer.
            assert page.evaluate("""() => {
                const a=models['first-chord.glb'];const mixer=new T.AnimationMixer(a.scene);
                const tracks=a.animations[0].tracks; const grab=a.scene.getObjectByName('ClawHead')||a.scene.getObjectByName('Claw.Head');
                const pos=grab.position.clone();
                mixer.clipAction(a.animations[0]).setLoop(T.LoopOnce,1).play(); mixer.setTime(.9);
                return pos.distanceTo(grab.position)>.001 && tracks.some(t=>t.name.includes('morphTargetInfluences'));
            }""")
        if s['file']=='players.glb':
            assert len([n for n in result['names'] if n.startswith(('T03_Bear','T15_Bunny','T21_Cat','T27_Penguin'))])==4
        if s['file'].startswith('blank-'): assert result['morphs']>0
        if s['file'].startswith('accessory-'):
            assert len(result['mount'])==1 and len(result['mount'][0]['mountPosition'])==3 and len(result['mount'][0]['mountQuaternion'])==4
        results.append({k:v for k,v in result.items() if k not in ['names','midi','slots']})
        print(f"{s['file']}: {s['bytes']:,} bytes, {result['tris']:,} triangles, bounds {result['dimensions']}",flush=True)
    # Render representative authored assets to ensure the geometry reaches real WebGL.
    for file in ['lounge.glb','target-ring.glb','first-chord.glb','players.glb','studio-keys.glb','voice-rack.glb','blank-bear.glb','accessory-fedora.glb']:
        page.evaluate("""file => {
            const m=models[file].scene,scene=new T.Scene();
            const box=new T.Box3().setFromObject(m),center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3()).length();
            scene.add(m,new T.HemisphereLight(0xffffff,0x68727d,2.3));const light=new T.DirectionalLight(0xffecd4,3.5);light.position.set(2,4,3);scene.add(light);
            const camera=new T.PerspectiveCamera(32,680/520,.001,100);camera.position.copy(center).add(new T.Vector3(.35,.25,1).normalize().multiplyScalar(size*1.75));camera.lookAt(center);renderer.render(scene,camera);
        }""",file)
        if os.getenv('JAZZ_ASSET_SCREENSHOTS'):
            dst=Path(os.environ['JAZZ_ASSET_SCREENSHOTS']);dst.mkdir(parents=True,exist_ok=True);page.screenshot(path=dst/(file+'.png'))
    browser.close()
server.shutdown()
print('PASS: 16 additional authored models, metadata, animation tracks, compressed payload, WebGL rendering')
