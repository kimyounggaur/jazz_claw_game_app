// Shared, on-demand WebGL learning panels. One GPU context draws the authored
// U02–06 and A04 models to separate 2D canvas surfaces synchronously. Screen
// readers and touch input continue to use the existing HTML learning controls.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { disposeGLTF } from './room-3d.js';

const ASSETS=new URL('../../assets/3d/',import.meta.url);
const SPECIES={'jazz-chord':'bear','tension':'bunny','guide-tone':'cat','ii-v-i':'penguin'};
const RACKS={'jazz-chord':'chord-rack','tension':'tension-rack','guide-tone':'voice-rack','ii-v-i':'cadence-rack'};
const ACCESSORIES={bunny:'accessory-bow',cat:'accessory-beret',penguin:'accessory-fedora'};
const CHROMATIC=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
const midiLabel=(n,octave=false)=>CHROMATIC[((n%12)+12)%12]+(octave?Math.floor(n/12)-1:'');
const vec=(...v)=>new THREE.Vector3(...v);
const qualityNames=new Set(['auto','low','medium','high']);
const fallbackColors={'bear':'#d3bde9','bunny':'#f5b9cd','cat':'#dfb279','penguin':'#91c6d6'};

function surface(w,h){
  const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
function makePanel(canvas,name) {
  return {canvas,name,scene:null,camera:null,root:null,dirty:true,state:'idle',yaw:0,fit:null,animating:false};
}
function initPanel(panel,env) {
  if(panel.scene)return;
  panel.scene=new THREE.Scene();
  panel.scene.environment=env;
  panel.scene.environmentIntensity=.5;
  panel.camera=new THREE.OrthographicCamera(-1,1,1,-1,.001,30);
  const root=new THREE.Group();panel.scene.add(root);panel.root=root;
  panel.scene.add(new THREE.HemisphereLight('#fff1d8','#5b7771',2.1));
  for(const [color,intensity,p] of [['#fff4e3',2.7,[-.9,1.7,2]],['#cde6ff',.85,[1,1.1,1.2]],['#ffe0ad',.45,[.2,1,-1]]]){
    const l=new THREE.DirectionalLight(color,intensity);l.position.set(...p);panel.scene.add(l);
  }
}
function makeEnvironment(renderer){
  const c=surface(256,128),ctx=c.getContext('2d');
  const gradient=ctx.createLinearGradient(0,0,0,c.height);
  gradient.addColorStop(0,'#f5ead6');gradient.addColorStop(.47,'#8a9b99');gradient.addColorStop(1,'#473f38');
  ctx.fillStyle=gradient;ctx.fillRect(0,0,c.width,c.height);
  ctx.fillStyle='#fff4dc';ctx.fillRect(18,14,44,54);ctx.fillRect(192,8,34,84);
  const t=new THREE.CanvasTexture(c);t.mapping=THREE.EquirectangularReflectionMapping;t.colorSpace=THREE.SRGBColorSpace;
  const pmrem=new THREE.PMREMGenerator(renderer),result=pmrem.fromEquirectangular(t);
  pmrem.dispose();t.dispose();return result;
}
function fitModel(panel,object,{yaw=.15,pitch=.12,margin=1.12,extraY=0}={}) {
  const box=new THREE.Box3().setFromObject(object);
  if(box.isEmpty())return;
  const size=box.getSize(vec()),center=box.getCenter(vec());
  panel.fit={box,size,center,yaw,pitch,margin,extraY};
  panel.dirty=true;
}
function frameCamera(panel,width,height) {
  const f=panel.fit;if(!f)return;
  const aspect=width/height,camera=panel.camera;
  const cx=f.center.x,cy=f.center.y+f.extraY,cz=f.center.z;
  const yaw=f.yaw+panel.yaw,pitch=f.pitch;
  const distance=Math.max(f.size.x,f.size.y,f.size.z)*3+1;
  camera.position.set(cx+Math.sin(yaw)*Math.cos(pitch)*distance,cy+Math.sin(pitch)*distance,cz+Math.cos(yaw)*Math.cos(pitch)*distance);
  camera.lookAt(cx,cy,cz);
  camera.updateMatrixWorld(true);
  // Size the ortho frustum from all 8 projected corners, not an assumed shape;
  // the same fit works for a narrow phone landscape and a tall rack.
  let xMax=0,yMax=0;
  for(const x of [f.box.min.x,f.box.max.x])for(const y of [f.box.min.y,f.box.max.y])for(const z of [f.box.min.z,f.box.max.z]){
    const view=vec(x,y,z).applyMatrix4(camera.matrixWorldInverse);
    xMax=Math.max(xMax,Math.abs(view.x));yMax=Math.max(yMax,Math.abs(view.y));
  }
  const halfH=Math.max(.001,yMax,xMax/aspect)*f.margin;
  camera.left=-halfH*aspect;camera.right=halfH*aspect;camera.top=halfH;camera.bottom=-halfH;camera.updateProjectionMatrix();
}

function chargeLabel(label,{role='',filled=false,active=false,base=false,hasToy=false}={}) {
  const c=surface(288,126),ctx=c.getContext('2d');
  ctx.clearRect(0,0,c.width,c.height);
  // Labels correspond to actual mission slots; base notes are not interactive.
  ctx.fillStyle=active?'#fee4a9':base?'#e8e9d4':'#f6efdd';
  ctx.fillRect(0,0,c.width,c.height);
  ctx.strokeStyle=active?'#ca8a32':filled?'#91a27d':'#cdbb93';
  ctx.lineWidth=active?7:4;ctx.strokeRect(4,4,c.width-8,c.height-8);
  let x=hasToy?206:144,maxW=hasToy?142:258;
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#123f3a';
  const showRole=role&&role!==label;
  const y=showRole?74:63;
  let font=showRole?55:66;
  do{ctx.font='700 '+font+'px system-ui, sans-serif';if(ctx.measureText(label).width<=maxW)break;font-=2;}while(font>18);
  ctx.fillText(label,x,y,maxW);
  if(showRole){
    ctx.fillStyle='#5f674f';ctx.font='600 24px system-ui, sans-serif';ctx.fillText(role,x,25,maxW);
  }
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
}
function badgeTexture(base,label) {
  const c=surface(256,256),ctx=c.getContext('2d');
  ctx.fillStyle='#f4e6cc';ctx.fillRect(0,0,c.width,c.height);
  if(base?.image){try{ctx.drawImage(base.image,0,0,256,256);}catch{}}
  let fs=146;
  do{ctx.font='700 '+fs+'px Georgia, serif';if(ctx.measureText(label).width<=216)break;fs-=4;}while(fs>18);
  ctx.fillStyle='#221d15';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(label,128,133,216);
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.flipY=false;return t;
}
function plushClone(model,{label,color,owned}) {
  const root=model.scene.clone(true);root.updateMatrixWorld(true);
  const materials=new Map();
  root.traverse(o=>{
    if(!o.isMesh)return;
    const clone=m=>{
      if(!m||!(/Jacquard|Boucle|Topstitch/.test(m.name)))return m;
      if(materials.has(m))return materials.get(m);
      const mat=m.clone();owned.materials.add(mat);materials.set(m,mat);
      if(/Jacquard/.test(m.name)&&label){const t=badgeTexture(m.map,label);owned.textures.add(t);mat.map=t;mat.color.set('#fff');}
      if(color&&/Boucle/.test(m.name))mat.color.set(color);
      if(color&&/Topstitch/.test(m.name))mat.color.set(color).multiplyScalar(.52);
      return mat;
    };
    o.material=Array.isArray(o.material)?o.material.map(clone):clone(o.material);
  });
  return root;
}
function makeOwned(){return {materials:new Set(),geometries:new Set(),textures:new Set()};}
function releaseOwned(o) {
  if(!o)return;
  for(const m of o.materials)m.dispose();
  for(const g of o.geometries)g.dispose();
  for(const t of o.textures)t.dispose();
}
function slotInfo(mission,selected,activeSlot) {
  const stage=mission.stageId,results=[];
  const token=id=>mission.choices?.find(t=>t.id===id);
  const assign=(n,s,role)=>{
    const t=token(selected[s?.id]??s?.initial);
    results[n-1]={
      slot:s?.id,label:t?.label||'＋',role:role??s?.label??'',token:t,filled:!!t,active:s?.id===activeSlot,base:!!s?.initial
    };
  };
  if(stage==='jazz-chord'){
    const roles=['ROOT','3','5','7'];
    if(mission.slots.length===1){
      for(let i=0;i<3;i++)results[i]={label:Number.isInteger(mission.baseNotes?.[i])?midiLabel(mission.baseNotes[i]):'–',role:roles[i],base:true,filled:false};
      assign(4,mission.slots[0],mission.mode==='listen'?'HEARD':'ADD');
    }else mission.slots.forEach((s,i)=>assign(i+1,s,roles[i]));
  }else if(stage==='tension'){
    results[0]={label:mission.baseLabel||'–',role:'BASE',base:true};assign(2,mission.slots[0],'＋');
  }else if(stage==='guide-tone') {
    const roles=['3','7','3','7','3','7'];
    for(let i=0;i<6;i++)results[i]={label:'–',role:roles[i],base:true};
    mission.slots.forEach(s=>assign(Number(s.column||0)+1+(s.voice==='lower'?3:0),s,s.label?.match(/\(([^)]*)\)/)?.[1]||roles[s.column]));
  }else {
    mission.slots.forEach((s,i)=>assign((s.column??i)+1,s,s.label));
  }
  return results;
}

export function createLearning3D({rackCanvas,pianoCanvas,collectionCanvas,onStatus=()=>{}}={}) {
  const panels={rack:makePanel(rackCanvas,'rack'),piano:makePanel(pianoCanvas,'piano'),collection:makePanel(collectionCanvas,'collection')};
  const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const assets=new Map(),loaded=new Set(),owned={rack:null,piano:null,collection:null};
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile=matchMedia('(pointer: coarse)').matches||innerWidth<720||(navigator.deviceMemory&&navigator.deviceMemory<=4);
  let renderer,renderCanvas,environment,quality='auto',visible=false,collectionVisible=false,disposed=false,failed=false,raf=0,last=0;
  let missionState=null,rackModel=null,rackDecoration=null,rackRevision=0,rackKey='',rackCommittedSignature='',rackPreparingSignature=null,palette={},palettePromise;
  let pendingMotion=null,flight=null,keys=[],notes=[],pianoModel=null,pianoOffset=0,pianoRevision=0,collectionModel=null,collectionRevision=0,captured=[];
  let pointer;
  function report(panel,state){
    if(!panel.canvas||panel.state===state)return;
    panel.state=state;
    panel.canvas.dataset.ready=state==='ready'?'true':'false';
    panel.canvas.dataset.state=state;
    if(state!=='ready')panel.canvas.dataset.drawn='false';
    onStatus({panel:panel.name,state});
  }
  for(const p of Object.values(panels)){
    if(p.canvas){p.canvas.dataset.ready='false';p.canvas.dataset.state='idle';}
  }
  function isMounted(p) {
    if(!p.canvas||document.hidden||!(p.name==='collection'?collectionVisible:visible))return false;
    const b=p.canvas.getBoundingClientRect();
    return b.width>4&&b.height>4;
  }
  function isVisible(p) {
    if(!isMounted(p))return false;
    const b=p.canvas.getBoundingClientRect(),viewH=innerHeight||document.documentElement.clientHeight;
    return b.bottom>0&&b.top<viewH;
  }
  function load(name) {
    if(!assets.has(name)){
      const promise=loader.loadAsync(new URL(name+'.glb',ASSETS).href).then(gltf=>{
        if(disposed){disposeGLTF(gltf.scene);throw new Error('Learning viewer disposed');}
        loaded.add(gltf.scene);return gltf;
      }).catch(err=>{assets.delete(name);throw err;});
      assets.set(name,promise);
    }
    return assets.get(name);
  }
  function loadPalette() {
    palettePromise??=fetch(new URL('palette.json',ASSETS)).then(r=>r.ok?r.json():{}).catch(()=>({})).then(p=>palette=p);
    return palettePromise;
  }
  function failAll(){
    failed=true;
    for(const p of Object.values(panels))report(p,'unavailable');
    if(raf)cancelAnimationFrame(raf);raf=0;
  }
  function ensureRenderer() {
    if(failed||disposed)return false;
    if(renderer)return true;
    try{
      renderCanvas=surface(8,8);
      renderer=new THREE.WebGLRenderer({canvas:renderCanvas,alpha:true,antialias:!mobile,powerPreference:mobile?'low-power':'high-performance',preserveDrawingBuffer:false});
      renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.22;
      renderer.setClearColor('#ffffff',0);
      renderCanvas.addEventListener('webglcontextlost',lost);
      environment=makeEnvironment(renderer);
      return true;
    }catch{renderer?.dispose();renderer=null;failAll();return false;}
  }
  function lost(e){e.preventDefault();failAll();}
  function schedule() {if(!disposed&&!failed&&!raf)raf=requestAnimationFrame(tick);}
  function invalidate(panel) {
    if(disposed||failed)return;
    if(panel)panel.dirty=true;
    else for(const p of Object.values(panels))p.dirty=true;
    schedule();
  }
  function effectiveQuality(){return quality==='auto'?(mobile?'medium':'high'):quality;}
  function outputSize(canvas) {
    const b=canvas.getBoundingClientRect(),q=effectiveQuality();
    const scale=Math.min(devicePixelRatio||1,q==='low'?1:q==='medium'?1.35:1.8);
    let width=Math.round(b.width*scale),height=Math.round(b.height*scale);
    const limit=q==='low'?140000:q==='medium'?260000:460000;
    if(width*height>limit){const m=Math.sqrt(limit/(width*height));width=Math.floor(width*m);height=Math.floor(height*m);}
    return [Math.max(1,width),Math.max(1,height)];
  }
  function draw(panel) {
    if(!renderer||!panel.scene||!panel.fit||!isMounted(panel))return;
    const [w,h]=outputSize(panel.canvas);
    renderer.setPixelRatio(1);renderer.setSize(w,h,false);
    if(panel.canvas.width!==w)panel.canvas.width=w;
    if(panel.canvas.height!==h)panel.canvas.height=h;
    frameCamera(panel,w,h);
    renderer.render(panel.scene,panel.camera);
    const ctx=panel.canvas.getContext('2d');if(!ctx)return;
    ctx.clearRect(0,0,w,h);ctx.drawImage(renderCanvas,0,0,w,h);
    if(panel.name==='piano'){
      // Keep the octave explicit: the authored F3–A5 model can represent an
      // octave-lower set of notes without playing/transposing the lesson audio.
      const range=midiLabel(53+pianoOffset,true)+' – '+midiLabel(81+pianoOffset,true);
      ctx.fillStyle='#e4e7db';ctx.textAlign='center';ctx.textBaseline='top';
      ctx.font='600 '+Math.max(10,Math.floor(w/32))+'px system-ui,sans-serif';
      // Draw in a dark label chip for visual clarity independent of CSS.
      const fs=Math.max(10,Math.floor(w/32)),tw=ctx.measureText(range).width+16,tx=(w-tw)/2;
      ctx.fillStyle='#133d37';ctx.fillRect(tx,3,tw,fs+7);ctx.fillStyle='#fff4dd';ctx.fillText(range,w/2,5);
      panel.canvas.dataset.range=range;
      const pressed=keys.filter(k=>notes.includes(k.midi+pianoOffset));
      panel.canvas.dataset.pressed=pressed.map(k=>k.midi+pianoOffset).join(',');
      panel.canvas.dataset.unmapped=notes.filter(n=>!pressed.some(k=>k.midi+pianoOffset===n)).join(',');
      for(const k of pressed){
        const pos=k.node.localToWorld(k.labelPoint.clone()).project(panel.camera);
        const x=(pos.x*.5+.5)*w,y=(.5-pos.y*.5)*h;
        const label=midiLabel(k.midi+pianoOffset,true),size=Math.max(8,Math.min(14,Math.floor(w/43)));
        ctx.font='700 '+size+'px system-ui,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
        const bw=ctx.measureText(label).width+4;
        ctx.fillStyle='#144f47';ctx.fillRect(x-bw/2,y-size*.59,bw,size*1.18);
        ctx.fillStyle='#fff8e3';ctx.fillText(label,x,y+.4);
      }
    }
    panel.canvas.dataset.drawn='true';
    panel.canvas.dataset.drawCalls=String(renderer.info.render.calls);
    panel.canvas.dataset.triangles=String(renderer.info.render.triangles);
    panel.dirty=false;
  }
  function tick(time) {
    raf=0;if(disposed||failed)return;
    const dt=Math.min(.08,Math.max(.001,(time-(last||time-16))/1000));last=time;
    let animate=false;
    const rack=panels.rack;
    if(flight&&isVisible(rack)){
      const t=clamp((time-flight.start)/flight.duration,0,1),smooth=t*t*(3-2*t);
      flight.obj.position.lerpVectors(flight.from,flight.to,smooth);
      flight.obj.position.y+=Math.sin(Math.PI*t)*.105;
      flight.obj.rotation.y=-(1-smooth)*.28;
      if(t>=1){flight.obj.position.copy(flight.to);flight.obj.rotation.y=0;flight=null;rack.canvas.dataset.handoff='complete';}
      else animate=true;
      rack.dirty=true;
    }else if(flight&&!isVisible(rack)){
      // Motion has no authority over the answer. If the user navigates away,
      // the token is still settled in the correct slot when they return.
      flight.obj.position.copy(flight.to);flight.obj.rotation.y=0;flight=null;rack.dirty=true;rack.canvas.dataset.handoff='complete';
    }
    const piano=panels.piano;
    if(isMounted(piano)&&keys.length){
      for(const k of keys){
        const to=notes.includes(k.midi+pianoOffset)?1:0;
        const old=k.press;k.press=(reduced||!isVisible(piano))?to:THREE.MathUtils.damp(old,to,22,dt);
        if(Math.abs(k.press-to)<.005)k.press=to;else animate=true;
        if(k.press!==old){
          // The original Keys.Cmaj7 quaternion track supplies its exact authored
          // press shape; other keys use the model's own authored pivot metadata.
          if(k.clip)k.node.quaternion.fromArray(k.clip.interpolant.evaluate(k.clip.start+(k.clip.end-k.clip.start)*k.press));
          else k.node.rotation.x=k.rest+k.radians*k.press;
          for(const e of k.mats){
            e.mat.color.copy(e.color).lerp(e.highlight,k.press*.82);
            if(e.mat.emissive)e.mat.emissive.copy(e.emissive).lerp(e.highlight,k.press*.38);
            if('emissiveIntensity' in e.mat)e.mat.emissiveIntensity=e.intensity+k.press*.32;
          }
          piano.dirty=true;
        }
      }
    }
    // Avoid multiple offscreen passes per tick except at a visible state change.
    try{for(const p of Object.values(panels))if(p.dirty&&p.state==='ready')draw(p);}catch{failAll();return;}
    if(animate)raf=requestAnimationFrame(tick);
  }
  function clearRoot(panel) {
    if(!panel.root)return;
    panel.root.clear();releaseOwned(owned[panel.name]);owned[panel.name]=makeOwned();
  }
  function clearRackDecoration(){
    flight=null;
    if(rackDecoration){rackDecoration.removeFromParent();rackDecoration.clear();}
    releaseOwned(owned.rack);owned.rack=makeOwned();
  }
  async function prepareRack() {
    const p=panels.rack,s=missionState;
    if(!p.canvas||!visible||!s||disposed||failed)return;
    if(rackCommittedSignature===s.signature&&rackModel&&!pendingMotion){report(p,'ready');invalidate(p);return;}
    if(rackPreparingSignature===s.signature)return;
    const rev=++rackRevision,stage=s.mission.stageId,key=RACKS[stage],species=SPECIES[stage];
    if(!key||!species)return;
    rackPreparingSignature=s.signature;
    if(!ensureRenderer())return;
    if(rackKey!==key||!rackModel)report(p,'loading');
    try {
      const [rack,plush]=await Promise.all([load(key),load(species),loadPalette()]);
      if(disposed||rev!==rackRevision||!visible)return;
      initPanel(p,environment.texture);
      if(rackKey!==key||!rackModel){
        clearRoot(p);rackModel=rack.scene.clone(true);p.root.add(rackModel);rackKey=key;
        // Angle the rack subtly to expose bevels without sacrificing legibility.
        fitModel(p,rackModel,{yaw:.095,pitch:.09,margin:1.13});
      }
      clearRackDecoration();
      rackDecoration=new THREE.Group();rackModel.add(rackDecoration);
      const entries=slotInfo(s.mission,s.selected,s.activeSlot);
      rackModel.updateMatrixWorld(true);
      const slots=[];
      rackModel.traverse(o=>{if(/^Slot_[1-6]$/.test(o.name))slots.push(o);});
      p.canvas.dataset.slots=String(slots.length);
      let animated=false;
      for(const slot of slots){
        const i=Number(slot.userData.slot||slot.name.split('_')[1])-1,entry=entries[i];
        if(!entry)continue;
        slot.traverse(n=>{if(/^Legend_/.test(n.name))n.visible=false;});
        const hasToy=!!entry.token;
        const tex=chargeLabel(entry.label,{role:entry.role,filled:entry.filled,active:entry.active,base:entry.base,hasToy});
        owned.rack.textures.add(tex);
        const geom=new THREE.PlaneGeometry(.158,.069);owned.rack.geometries.add(geom);
        const material=new THREE.MeshBasicMaterial({map:tex,toneMapped:false});owned.rack.materials.add(material);
        const front=new THREE.Mesh(geom,material);
        // Translate the actual slot pivot to root-local coordinates.
        const local=rackModel.worldToLocal(slot.getWorldPosition(vec()));
        front.position.copy(local).add(vec(0,0,.016));rackDecoration.add(front);
        if(hasToy){
          const color=palette?.[stage]?.[entry.token.label]||fallbackColors[species];
          const obj=plushClone(plush,{label:entry.token.label,color,owned:owned.rack});
          const bb=new THREE.Box3().setFromObject(obj),size=bb.getSize(vec()),center=bb.getCenter(vec());
          const scale=Math.min(.42,.080/Math.max(.001,size.y),.066/Math.max(.001,size.x));
          obj.scale.setScalar(scale);
          const to=local.clone().add(vec(-.045-center.x*scale,-.04-bb.min.y*scale,.061-center.z*scale));
          obj.position.copy(to);rackDecoration.add(obj);
          const requested=pendingMotion&&pendingMotion.missionId===s.mission.id&&pendingMotion.tokenId===entry.token.id&&(!pendingMotion.slotId||pendingMotion.slotId===entry.slot);
          if(requested&&!animated&&!reduced){
            const from=to.clone().add(vec(-.09,-.125,.035));obj.position.copy(from);
            flight={obj,from,to,start:performance.now(),duration:720};
            p.canvas.dataset.handoff='moving';animated=true;
          }
        }
      }
      if(pendingMotion?.missionId===s.mission.id)pendingMotion=null;
      if(!animated)p.canvas.dataset.handoff='complete';
      p.canvas.dataset.stage=stage;p.canvas.dataset.asset=key+'.glb';
      p.canvas.dataset.filled=String(entries.filter(x=>x?.token).length);
      rackCommittedSignature=s.signature;report(p,'ready');invalidate(p);
    }catch{
      if(rev===rackRevision)report(p,'unavailable');
    }finally{
      if(rev===rackRevision)rackPreparingSignature=null;
    }
  }
  async function preparePiano(){
    const p=panels.piano;
    if(!p.canvas||!visible||disposed||failed||!notes.length)return;
    if(!ensureRenderer())return;
    if(pianoModel){report(p,'ready');invalidate(p);return;}
    if(p.state==='loading')return;
    const rev=++pianoRevision;
    report(p,'loading');
    try{
      const gltf=await load('studio-keys');
      if(disposed||!visible||rev!==pianoRevision)return;
      initPanel(p,environment.texture);clearRoot(p);
      pianoModel=gltf.scene.clone(true);p.root.add(pianoModel);
      keys=[];
      const authored=gltf.animations.find(a=>a.name==='Keys.Cmaj7');
      const trackByKey=new Map();
      for(const track of authored?.tracks||[]){
        const name=/Key_(\d+)\.quaternion$/.exec(track.name);
        if(!name||track.getValueSize()!==4)continue;
        // Locate the first/most depressed authored key from its quaternion
        // track; stop at that point so display remains synchronized to audio.
        const count=track.times.length,base=new THREE.Quaternion().fromArray(track.values,0);
        let peak=0,max=0,lastRest=0;
        for(let i=1;i<count;i++){
          const d=base.angleTo(new THREE.Quaternion().fromArray(track.values,i*4));
          if(d<1e-5&&peak===0)lastRest=i;
          if(d>max+1e-6){max=d;peak=i;}
        }
        if(peak>lastRest)trackByKey.set(Number(name[1]),{interpolant:track.createInterpolant(new Float32Array(4)),start:track.times[lastRest],end:track.times[peak]});
      }
      pianoModel.traverse(o=>{
        const midi=Number(o.userData.midi??(/^Key_\d+$/.test(o.name)?o.name.slice(4):NaN));
        if(!Number.isInteger(midi)||midi<53||midi>81)return;
        const mats=[],set=new Map();
        o.traverse(child=>{
          if(!child.isMesh)return;
          const clone=src=>{
            if(set.has(src))return set.get(src);
            const mat=src.clone();owned.piano.materials.add(mat);set.set(src,mat);
            if(mat.color)mats.push({mat,color:mat.color.clone(),emissive:mat.emissive?.clone()||new THREE.Color('#000'),intensity:mat.emissiveIntensity||0,highlight:new THREE.Color('#26ad99')});
            return mat;
          };
          child.material=Array.isArray(child.material)?child.material.map(clone):clone(child.material);
        });
        o.updateWorldMatrix(true,true);
        const box=new THREE.Box3().setFromObject(o);
        const center=box.getCenter(vec());
        const labelPoint=o.worldToLocal(vec(center.x,box.max.y+.002,box.max.z-.012));
        keys.push({node:o,midi,rest:o.rotation.x,radians:Number(o.userData.pressRadiansX)||.038,press:0,mats,labelPoint,clip:trackByKey.get(midi)});
      });
      p.canvas.dataset.keys=String(keys.length);p.canvas.dataset.authoredKeys=String(trackByKey.size);
      p.canvas.dataset.asset='studio-keys.glb';
      // View from above to make each separate black and white key discernible.
      fitModel(p,pianoModel,{yaw:-.045,pitch:.80,margin:1.13,extraY:.015});
      report(p,'ready');invalidate(p);
    }catch{if(rev===pianoRevision)report(p,'unavailable');}
  }
  async function prepareCollection(species='all',enabled=true) {
    const p=panels.collection;
    if(!p.canvas||!collectionVisible||disposed||failed)return;
    const rev=++collectionRevision;
    if(!ensureRenderer())return;
    report(p,'loading');
    try {
      const [gltf,acc]=await Promise.all([
        load(species==='all'?'players':'blank-'+species),
        enabled&&ACCESSORIES[species]?load(ACCESSORIES[species]):Promise.resolve(null),loadPalette()]);
      if(disposed||!collectionVisible||rev!==collectionRevision)return;
      initPanel(p,environment.texture);clearRoot(p);p.yaw=0;
      if(species==='all')collectionModel=gltf.scene.clone(true);
      else{
        const item=[...captured].reverse().find(c=>SPECIES[c.stageId]===species);
        const color=item&&palette?.[item.stageId]?.[item.label];
        collectionModel=plushClone(gltf,{label:item?.label,color,owned:owned.collection});
      }
      p.root.add(collectionModel);
      if(acc){
        const accessory=acc.scene.clone(true);let mount;
        accessory.traverse(o=>{if(Array.isArray(o.userData.mountPosition))mount=o.userData;});
        if(mount){accessory.position.fromArray(mount.mountPosition);if(Array.isArray(mount.mountQuaternion))accessory.quaternion.fromArray(mount.mountQuaternion);}
        collectionModel.add(accessory);
      }
      fitModel(p,collectionModel,{yaw:species==='all'?0:.18,pitch:.075,margin:1.23});
      p.canvas.dataset.asset=species==='all'?'players.glb':'blank-'+species+'.glb';
      p.canvas.dataset.species=species;p.canvas.dataset.accessory=acc?'true':'false';
      report(p,'ready');invalidate(p);
    }catch{if(rev===collectionRevision)report(p,'unavailable');}
  }
  function setMission(mission,selected={},activeSlot,{animateTokenId,animateSlotId}={}){
    if(!mission)return;
    const prev=missionState;
    const same=prev?.mission.id===mission.id;
    const changed=mission.slots?.find(s=>selected[s.id]!==prev?.selected?.[s.id]&&selected[s.id]===animateTokenId);
    if(animateTokenId)pendingMotion={missionId:mission.id,tokenId:animateTokenId,slotId:animateSlotId||changed?.id};
    else if(!same)pendingMotion=null;
    const signature=JSON.stringify([mission.id,activeSlot,mission.slots?.map(s=>selected[s.id]??s.initial??null)]);
    if(prev?.signature===signature&&!animateTokenId)return;
    missionState={mission,selected:{...selected},activeSlot,signature};
    if(visible)void prepareRack();
  }
  function setNotes(next=[]){
    const updated=[...new Set((next||[]).filter(Number.isInteger))].sort((a,b)=>a-b);
    if(updated.length===notes.length&&updated.every((n,i)=>n===notes[i]))return;
    notes=updated;
    pianoOffset=[0,-12,12,-24,24].reduce((best,offset)=>{
      const fit=x=>notes.filter(n=>n>=53+x&&n<=81+x).length;
      return fit(offset)>fit(best)?offset:best;
    },0);
    if(visible&&notes.length)void preparePiano();
    if(pianoModel)invalidate(panels.piano);
  }
  function setVisible(value){
    if(disposed||visible===Boolean(value))return;
    visible=Boolean(value);
    if(visible){if(missionState)void prepareRack();if(notes.length)void preparePiano();invalidate();}
    else{++rackRevision;++pianoRevision;rackPreparingSignature=null;report(panels.rack,'idle');report(panels.piano,'idle');if(flight)invalidate(panels.rack);}
  }
  function setQuality(next){
    quality=qualityNames.has(next)?next:'auto';invalidate();
  }
  function showCollection({captured:items=[]}={}){
    captured=Array.isArray(items)?items:[];collectionVisible=true;void prepareCollection('all');
  }
  function setCollectionAccessory({species='all',enabled=true}={}){
    if(!['all','bear','bunny','cat','penguin'].includes(species))return;
    collectionVisible=true;void prepareCollection(species,enabled);
  }
  function hideCollection(){collectionVisible=false;++collectionRevision;}
  function dispose(){
    if(disposed)return;disposed=true;++rackRevision;++pianoRevision;++collectionRevision;
    cancelAnimationFrame(raf);observer?.disconnect();
    for(const [el,name,fn] of listeners)el.removeEventListener(name,fn);
    renderCanvas?.removeEventListener('webglcontextlost',lost);
    for(const o of Object.values(owned))releaseOwned(o);
    for(const root of loaded)disposeGLTF(root);loaded.clear();assets.clear();
    environment?.dispose();renderer?.dispose();renderer?.forceContextLoss();
  }
  const listeners=[];
  function listen(el,name,fn,opts){if(!el)return;el.addEventListener(name,fn,opts);listeners.push([el,name,fn]);}
  function refresh(){invalidate();}
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(refresh):null;
  for(const p of Object.values(panels))if(p.canvas)observer?.observe(p.canvas);
  listen(window,'resize',refresh,{passive:true});listen(window,'scroll',schedule,{passive:true});listen(document,'visibilitychange',refresh,{passive:true});
  listen(collectionCanvas,'pointerdown',e=>{
    pointer={id:e.pointerId,x:e.clientX,y:e.clientY,start:panels.collection.yaw};
  },{passive:true});
  listen(collectionCanvas,'pointermove',e=>{
    if(!pointer||pointer.id!==e.pointerId||!collectionVisible)return;
    const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
    if(Math.abs(dx)<Math.abs(dy))return;
    panels.collection.yaw=clamp(pointer.start+dx*.012,-Math.PI,Math.PI);invalidate(panels.collection);
  },{passive:true});
  listen(collectionCanvas,'pointerup',()=>{pointer=null;},{passive:true});listen(collectionCanvas,'pointercancel',()=>{pointer=null;},{passive:true});
  return {setMission,setNotes,setQuality,setVisible,showCollection,setCollectionAccessory,hideCollection,dispose};
}
