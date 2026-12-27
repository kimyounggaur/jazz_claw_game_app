// Live model presentation only. All prize probabilities, collisions, timing,
// curriculum and progress stay in the existing learning engine.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD, topItemAt } from '../world.js';
import { QUALITY, ease, createClipSampler, measurePlush, createFlexibleConduit, prizePath } from './mechanism-visuals.js';
import { createLounge3D, loadTargetRing3D } from './room-3d.js';
import { createSoftBody } from './soft-body.js';
import { createPlushDeformer } from './plush-deformer.js';

const ASSETS = new URL('../../assets/3d/', import.meta.url);
const SPECIES = {'jazz-chord':'bear',tension:'bunny','guide-tone':'cat','ii-v-i':'penguin'};
const FALLBACK_COLORS = ['#b6c7ff','#ffa0ac','#d7aeee','#ffba7e','#77d8c5','#ff9270','#96c9f9','#ffda80','#caa0fb','#ff9b93','#a4dd9e','#f4ac79'];
const X = x => (x - 50) * .0092, Z = z => (30 - z) * .009;
const FLOOR = .64, SOCKET = 1.428, REST_HEAD = 1.329, CABLE_LENGTH = .099, TOY_TO_HEAD = .401;
const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
const V = (x,y,z) => new THREE.Vector3(x,y,z);

function labelColor(token, stage, palette) {
  const known = palette?.[stage]?.[token.label];
  if (typeof known === 'string' && /^#[0-9a-f]{6}$/i.test(known)) return known;
  if (stage === 'jazz-chord') {
    const initial = {A:'#b6c7ff','B♭':'#ffa0ac',B:'#d7aeee',D:'#ffba7e'};
    if (initial[token.label]) return initial[token.label];
  }
  const midi = token.notes?.[0] ?? 60;
  return FALLBACK_COLORS[((midi % 12) + 12) % 12];
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width=w; c.height=h;
  return c;
}

function makeEnvironment(renderer) {
  // Local studio reflection texture. No network HDRI, cube-camera updates,
  // shadow map or expensive real-time transparent/refraction passes.
  const c=makeCanvas(512,256),ctx=c.getContext('2d');
  const g=ctx.createLinearGradient(0,0,0,256);
  g.addColorStop(0,'#fbecd4');g.addColorStop(.36,'#adb3ba');
  g.addColorStop(.55,'#514f4a');g.addColorStop(.78,'#383326');g.addColorStop(1,'#483b2d');
  ctx.fillStyle=g;ctx.fillRect(0,0,512,256);
  ctx.fillStyle='#fff8ec';ctx.fillRect(19,36,76,109);
  ctx.fillStyle='#e8f5ff';ctx.fillRect(154,56,34,105);
  ctx.fillStyle='#fff2d5';ctx.fillRect(308,27,92,87);
  ctx.fillStyle='#efe1c5';ctx.fillRect(446,44,18,106);
  const tex=new THREE.CanvasTexture(c);
  tex.mapping=THREE.EquirectangularReflectionMapping;
  tex.colorSpace=THREE.SRGBColorSpace;
  const pmrem=new THREE.PMREMGenerator(renderer);
  const target=pmrem.fromEquirectangular(tex);
  pmrem.dispose();tex.dispose();
  return target;
}

function badgeTexture(base,label,anisotropy) {
  const c=makeCanvas(384,384),ctx=c.getContext('2d',{alpha:false});
  ctx.fillStyle='#f4e6cc';ctx.fillRect(0,0,c.width,c.height);
  if(base?.image) {
    try {ctx.drawImage(base.image,0,0,c.width,c.height);} catch { /* use cream fallback */ }
  }
  let size=220;
  const family=label.length===1?'Georgia, "Times New Roman", serif':'Arial, "Noto Sans", sans-serif';
  do {ctx.font=`bold ${size}px ${family}`; if(ctx.measureText(label).width<=330)break;size-=4;} while(size>18);
  ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#221a17';
  ctx.fillText(label,192,193,330);ctx.restore();
  const t=new THREE.CanvasTexture(c);
  t.colorSpace=THREE.SRGBColorSpace;t.flipY=false;t.anisotropy=anisotropy;
  return t;
}

function tagTexture(label) {
  const h=92,w=Math.round((18+label.length*10)*h/21);
  const c=makeCanvas(w,h),ctx=c.getContext('2d');
  // Width is dictated by the whole code name; no truncation of ♭, ♯ or octave.
  ctx.fillStyle='#102d2b';ctx.strokeStyle='#edc086';ctx.lineWidth=6;
  ctx.beginPath();
  if(ctx.roundRect)ctx.roundRect(3,3,w-6,86,Math.min(33,w/2-3));
  else {const r=Math.min(33,w/2-3);ctx.moveTo(3+r,3);ctx.arcTo(w-3,3,w-3,89,r);ctx.arcTo(w-3,89,3,89,r);ctx.arcTo(3,89,3,3,r);ctx.arcTo(3,3,w-3,3,r);}
  ctx.fill();ctx.stroke();
  let size=65;
  do{ctx.font=`bold ${size}px Arial, sans-serif`;if(ctx.measureText(label).width<w-18)break;size-=2;}while(size>22);
  ctx.fillStyle='#fff2d9';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(label,w/2,47,w-18);
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t;
}

function disposeSceneResources(root) {
  const materials=new Set(),textures=new Set(),geometries=new Set();
  root?.traverse(o=>{
    if(o.geometry)geometries.add(o.geometry);
    for(const m of Array.isArray(o.material)?o.material:[o.material])if(m)materials.add(m);
  });
  for(const m of materials) {
    for(const val of Object.values(m))if(val?.isTexture)textures.add(val);
    m.dispose();
  }
  const images=new Set();
  for(const t of textures){if(t.image?.close)images.add(t.image);t.dispose();}
  for(const i of images)i.close();
  for(const g of geometries)g.dispose();
}

function shadowMap() {
  const c=makeCanvas(64,64),ctx=c.getContext('2d');
  const g=ctx.createRadialGradient(32,32,4,32,32,32);
  g.addColorStop(0,'rgba(3,14,9,.57)');g.addColorStop(.52,'rgba(3,14,9,.37)');
  g.addColorStop(1,'rgba(3,14,9,0)');ctx.fillStyle=g;ctx.fillRect(0,0,64,64);
  return new THREE.CanvasTexture(c);
}

function findNode(root, name) {
  return root.getObjectByName(name) || root.getObjectByName(name.replaceAll('.',''));
}

function directedLight(scene, color, strength, position) {
  const l=new THREE.DirectionalLight(color,strength);l.position.set(...position);
  l.target.position.set(0,1,0);scene.add(l,l.target);return l;
}

export async function createMachine3D({canvas,onInvalidate=()=>{},onFailure=()=>{}}) {
  let renderer, env, machine, disposed=false, contextLost=false, roundRevision=0;
  const templates=new Map(), loading=new Map(), entries=new Map();
  const instances=[], staticBatches=[];
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-.55,.55,.55,-.55,.05,20);
  const toys=new THREE.Group();scene.add(toys);
  let width=1,height=1,metersPerPixel=.003,points=[],serialized='',palette={},species='bear',toyScale=.8;
  let shadowTexture,shadowMaterial,shadowGeometry,aimRing,aimDot,aimMaterial,screenPlane,screenCanvas,screenTexture,screenMat;
  const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const controller=new AbortController();
  const savedRotations=new Map();
  const nodes={},vector=V(0,0,0),down=V(0,-1,0),zAxis=V(0,0,1),screenQ=new THREE.Quaternion(),straight=new THREE.Quaternion();
  let keyLight,tagRight=V(1,0,0),tagUp=V(0,1,0),direction=V(0,0,0),roundReady=false;
  let lastScreen='';
  const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
  let clips,conduit,lounge=null,loungePromise=null,ringAsset=null,ringPromise=null;
  let currentProfile='auto',quality='medium',slowFrames=0,drawDt=.016,lastDraw=0;
  let insideLight,flashTimer=0,flashColor='#ffe6bb';const glass=new Set(),lights=new Map();
  let metrics={height:.24,radius:.08,gripY:.112,halfX:.08,halfZ:.08,minY:0},gripOffset=TOY_TO_HEAD;
  let desiredView='cabinet',view='cabinet',camFrom=null,camTo=null,camStart=0,camDuration=0;
  let yaw=0,pitchAdjust=0,zoomLevel=1,camPose=null,firstRound=true,introRequested=false,introPending=false,roomWanted=false;
  let renderStart=0,lastState='ready',interacted=false,prize=null,lastPrizeScreen=null,demoModel=null,demoPromise=null,demo=null;
  let controlsPoints=[];
  const handoffDuration=980;
  const deformer=createPlushDeformer(),padMeshes=[];
  let softAnimating=false,softFrameGap=0,softSamples=[],softTotals={steps:0,jawHits:0,floorHits:0,neighborHits:0,peakStrain:0,peakDisplacement:0,peakVertex:0};
  const resetSoftTotals=()=>{softTotals={steps:0,jawHits:0,floorHits:0,neighborHits:0,peakStrain:0,peakDisplacement:0,peakVertex:0};};
  canvas.dataset.softBody='pbd-lattice';
  const tempQ=new THREE.Quaternion(),actualGrip=new THREE.Vector3();
  const isMobile = matchMedia('(pointer: coarse)').matches || innerWidth < 720 || (navigator.deviceMemory && navigator.deviceMemory <= 4);
  const autoQuality=()=>isMobile?(navigator.deviceMemory&&navigator.deviceMemory<=3?'low':'medium'):'medium';
  quality=autoQuality();
  function lost(event) {
    event.preventDefault();contextLost=true;
    if(!disposed)onFailure(new Error('WebGL context lost'));
  }
  canvas.addEventListener('webglcontextlost',lost,false);
  const loadingProgress=()=>{if(!disposed&&!contextLost)onInvalidate();};

  function clearEntries(){
    for(const b of instances){toys.remove(b.mesh);b.soft.dispose();b.mesh.dispose();}
    instances.length=0;
    for(const e of entries.values()){
      toys.remove(e.group,e.shadow,e.tag);
      for(const bound of e.softBindings)bound.dispose();
      deformer.clear(e.softSlot);
      for(const mat of e.materials)mat.dispose();
      for(const t of e.textures)t.dispose();
      e.tag.material.dispose();
    }
    entries.clear();points=[];softAnimating=false;
  }

  function dispose() {
    if(disposed)return;
    disposed=true;roundRevision++;controller.abort();
    canvas.removeEventListener('webglcontextlost',lost);
    clearPrize();
    if(demo)endDemo(false);
    if(demoModel){disposeSceneResources(demoModel.scene);demoModel=null;}
    lounge?.dispose();ringAsset?.dispose();conduit?.dispose();
    clearEntries();
    for(const b of staticBatches) b.geometry.dispose();
    if(machine)disposeSceneResources(machine.scene);
    for(const template of templates.values())disposeSceneResources(template.scene);
    templates.clear();deformer.dispose();
    for(const g of [shadowGeometry,aimRing?.geometry,aimDot?.geometry,screenPlane?.geometry])g?.dispose();
    for(const m of [shadowMaterial,aimMaterial,screenMat])m?.dispose();
    shadowTexture?.dispose();screenTexture?.dispose();env?.dispose();renderer?.dispose();
  }

  async function load(name){
    let promise=loading.get(name);
    if(!promise) {
      promise=loader.loadAsync(new URL(name+'.glb',ASSETS).href).then(model=>{
        if(disposed){disposeSceneResources(model.scene);throw new Error('Renderer disposed');}
        if(name!=='machine') templates.set(name,model);
        return model;
      }).catch(error=>{loading.delete(name);throw error;});
      loading.set(name,promise);
    }
    return promise;
  }

  try {
    renderer=new THREE.WebGLRenderer({canvas,antialias:!isMobile,alpha:false,powerPreference:isMobile?'low-power':'high-performance',preserveDrawingBuffer:false});
    renderer.outputColorSpace=THREE.SRGBColorSpace;
    renderer.toneMapping=THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure=1.18;
    renderer.shadowMap.enabled=false;
    scene.background=new THREE.Color('#0e2423');
    env=makeEnvironment(renderer);scene.environment=env.texture;scene.environmentIntensity=.76;
    scene.add(new THREE.HemisphereLight('#ffeacc','#546b6c',1.3));
    keyLight=directedLight(scene,'#fff0dd',2.65,[.1,2.28,2.6]);
    directedLight(scene,'#fff4d8',1.05,[-1.65,1.6,1.3]);
    directedLight(scene,'#c8e4f4',.7,[1.4,1.2,1.5]);
    // A broad inside fill keeps the original embroidered plush and text readable.
    insideLight=new THREE.PointLight('#ffe6bb',1.2,1.6,2);
    insideLight.position.set(0,1.42,.31);scene.add(insideLight);
    const [m,p]=await Promise.all([load('machine'),fetch(new URL('palette.json',ASSETS),{signal:controller.signal}).then(r=>r.ok?r.json():{}).catch(()=>({}))]);
    if(disposed||contextLost)throw new Error('Renderer unavailable');
    machine=m;palette=p;scene.add(machine.scene);
    machine.scene.traverse(o=>{
      if(o.isMesh)for(const mat of Array.isArray(o.material)?o.material:[o.material]){
        // A subtle clear glass tint, no order-dependent fog in front of labels.
        if(mat.name.startsWith('Low iron window')){mat.opacity=.025;mat.transparent=true;mat.depthWrite=false;glass.add(mat);}
        if(mat.name.startsWith('Receiver clear acrylic')){mat.opacity=.11;mat.transparent=true;mat.depthWrite=false;}
        if(mat.name.startsWith('Polished glass edges')){mat.depthWrite=false;}
        if(mat.metalness>.75&&mat.roughness<.26)mat.roughness=.28;
        if(mat.map)mat.map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
      if(/Filament|Backlit logotype|Scarlet lightpipe/.test(mat.name)&&!lights.has(mat))lights.set(mat,{color:mat.emissive?.clone(),power:mat.emissiveIntensity});
      }
    });
    for(const name of ['Gantry.Bridge','Gantry.Winch','Lift.BraidedCable','Lift.CoiledConduit','Claw.Head',
      'Claw.Finger.Back','Claw.Finger.L','Claw.Finger.R','Claw.Elbow.Back','Claw.Elbow.L','Claw.Elbow.R',
      'Joystick.Gimbal','Joystick.Foot','Button.Plunger','Button.Bezel','Hinge.X','Display.LED.Cmaj7','Display.Lens']){
      const node=findNode(machine.scene,name);
      if(node){nodes[name]=node;savedRotations.set(node,node.quaternion.clone());}
    }
    for(const name of ['Claw.Head','Gantry.Bridge','Gantry.Winch','Lift.BraidedCable']){
      if(!nodes[name])throw new Error('Missing machine rig: '+name);
    }
    clips=createClipSampler(machine);
    nodes['Claw.Head'].traverse(o=>{
      if(o.isMesh&&!Array.isArray(o.material)&&o.material.name==='Mech | Nitrile'){
        o.geometry.computeBoundingBox();
        padMeshes.push({mesh:o,center:o.geometry.boundingBox.getCenter(V())});
      }
    });
    canvas.dataset.softJawPads=String(padMeshes.length);
    conduit=createFlexibleConduit(nodes['Lift.CoiledConduit'],scene);
    canvas.dataset.rigClips=String(clips.size);
    keyLight.castShadow=false;
    keyLight.shadow.mapSize.set(1024,1024);
    Object.assign(keyLight.shadow.camera,{left:-.85,right:.85,top:1.05,bottom:-1.05,near:.1,far:5});
    keyLight.shadow.bias=-.0003;keyLight.shadow.normalBias=.008;keyLight.shadow.radius=2;
    renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    renderer.transmissionResolutionScale=.55;
    // Bake static cabinet primitives with like materials into draw batches.
    batchStaticCabinet();
    shadowTexture=shadowMap();
    shadowMaterial=new THREE.MeshBasicMaterial({map:shadowTexture,transparent:true,depthWrite:false});
    shadowGeometry=new THREE.PlaneGeometry(1,1);
    aimMaterial=new THREE.MeshBasicMaterial({color:'#ffd38c',opacity:.88,transparent:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false});
    aimRing=new THREE.Mesh(new THREE.RingGeometry(.069,.073,36),aimMaterial);aimRing.rotation.x=-Math.PI/2;
    aimDot=new THREE.Mesh(new THREE.CircleGeometry(.0053,20),aimMaterial);aimDot.rotation.x=-Math.PI/2;
    scene.add(aimRing,aimDot);
    // Preserve the immediately visible procedural ring if optional asset
    // loading is slow or blocked; use original U01 as soon as it is decoded.
    ringPromise=loadTargetRing3D(loader).then(asset=>{
      if(disposed){asset.dispose();return;}
      ringAsset=asset;scene.add(asset.group);asset.group.visible=false;
      canvas.dataset.targetAsset='original';loadingProgress();
    }).catch(()=>{if(!disposed)canvas.dataset.targetAsset='procedural';});
    // Real display surface on the existing Cmaj7 LED assembly. Only a public
    // mission title/base or aimed token is shown; no unrequested solution.
    if(nodes['Display.Lens'] && nodes['Display.LED.Cmaj7']){
      nodes['Display.LED.Cmaj7'].visible=false;
      screenCanvas=makeCanvas(512,144);
      screenTexture=new THREE.CanvasTexture(screenCanvas);screenTexture.colorSpace=THREE.SRGBColorSpace;
      screenMat=new THREE.MeshBasicMaterial({map:screenTexture,toneMapped:false,side:THREE.DoubleSide,depthWrite:false});
      screenPlane=new THREE.Mesh(new THREE.PlaneGeometry(.249,.070),screenMat);
      // Local XY in this child of the original tilted display.
      const lens=nodes['Display.Lens'];
      screenPlane.rotation.x=-Math.PI/2;screenPlane.position.y=.003;screenPlane.renderOrder=2;lens.add(screenPlane);
    }
    applyQuality(quality);
  } catch(error) {dispose();throw error;}

  function batchStaticCabinet() {
    machine.scene.updateMatrixWorld(true);
    const buckets=new Map();
    machine.scene.traverse(o=>{
      if(!o.isMesh||Array.isArray(o.material)||o.material.transparent||o.morphTargetInfluences?.length)return;
      let ancestor=o,staticPart=false;
      while(ancestor&&ancestor!==machine.scene){
        if(/^C(?:0[1-9]|1[023])_/.test(ancestor.name)||/^GantryFixedTracks/.test(ancestor.name)){staticPart=true;break;}
        ancestor=ancestor.parent;
      }
      if(!staticPart)return;
      const signature=Object.entries(o.geometry.attributes).map(([name,a])=>name+':'+a.itemSize).sort().join('|');
      const key=o.material.uuid+'|'+!!o.geometry.index+'|'+signature;
      if(!buckets.has(key))buckets.set(key,[]);
      buckets.get(key).push(o);
    });
    for(const meshes of buckets.values()){
      if(meshes.length<2)continue;
      const baked=meshes.map(mesh=>{
        // The GLB uses quantized geometry. Convert decoded normalized vertex
        // values before baking world-space transforms, never clamp them back.
        const g=new THREE.BufferGeometry();
        for(const [name,a] of Object.entries(mesh.geometry.attributes)){
          const values=new Float32Array(a.count*a.itemSize);
          for(let i=0;i<a.count;i++)for(let j=0;j<a.itemSize;j++)values[i*a.itemSize+j]=a.getComponent(i,j);
          g.setAttribute(name,new THREE.BufferAttribute(values,a.itemSize));
        }
        if(mesh.geometry.index)g.setIndex(mesh.geometry.index.clone());
        return g.applyMatrix4(mesh.matrixWorld);
      });
      const combined=mergeGeometries(baked);
      for(const g of baked)g.dispose();
      if(!combined)continue;
      const batch=new THREE.Mesh(combined,meshes[0].material);
      for(const mesh of meshes)mesh.visible=false;
      scene.add(batch);staticBatches.push(batch);
    }
  }

  function applyQuality(q){
    const previous=quality;
    quality=q;const p=QUALITY[q];
    if(previous!==q&&entries.size){
      for(const e of entries.values())rebuildSoftBody(e);
      if(prize)rebuildSoftBody(prize.entry);
      deformer.configure(entries.values().next().value.body);
      for(const e of entries.values())deformer.update(e.softSlot,e.body);
      if(prize)deformer.update(prize.entry.softSlot,prize.entry.body);
      softAnimating=!reduceMotion.matches;
    }
    renderer.shadowMap.enabled=p.shadow;keyLight.castShadow=p.shadow;
    scene.environmentIntensity=q==='high'?1.05:q==='low'?.62:.76;
    // Transmission is restricted to the optional high tier. The blend and
    // low-resolution refraction buffer preserve the view of the token labels.
    for(const mat of glass){
      mat.opacity=q==='high'?.16:q==='medium'?.04:.025;
      mat.envMapIntensity=q==='high'?1.5:.8;
      if(mat.isMeshPhysicalMaterial){
        mat.transmission=p.refraction?.68:0;mat.thickness=.005;mat.ior=1.45;
      }
      mat.needsUpdate=true;
    }
    machine?.scene.traverse(o=>{
      if(o.isMesh){o.castShadow=p.shadow&&!(Array.isArray(o.material)?o.material:[o.material]).some(m=>m?.transparent);
        o.receiveShadow=p.shadow;}
    });
    for(const b of staticBatches){b.castShadow=p.shadow;b.receiveShadow=p.shadow;}
    for(const b of instances){b.mesh.castShadow=p.shadow;b.mesh.receiveShadow=p.shadow;}
    for(const e of entries.values())e.group.traverse(o=>{if(o.isMesh){o.castShadow=p.shadow;o.receiveShadow=p.shadow;}});
    lounge?.setQuality(q);canvas.dataset.quality=q;canvas.dataset.qualityMode=currentProfile;
    resize(width,height);
  }
  function setQuality(mode='auto'){
    if(!['auto','low','medium','high'].includes(mode))return quality;
    currentProfile=mode;slowFrames=0;
    applyQuality(mode==='auto'?autoQuality():mode);loadingProgress();return quality;
  }
  function cameraProfile(type){
    const ratio=width/height,cabCenter=.984,baseSpan=Math.max(1.14,1.05*ratio);
    if(type==='room')return {span:Math.max(4.65,2.8*ratio)/zoomLevel,y:.92,z:.04,pitch:THREE.MathUtils.degToRad(8)+pitchAdjust,yaw:.10+yaw};
    if(type==='controls')return {span:Math.max(1.37,1.72*ratio)/zoomLevel,y:.86,z:.075,pitch:THREE.MathUtils.degToRad(29)+pitchAdjust,yaw};
    return {span:baseSpan/zoomLevel,y:cabCenter,z:.025,pitch:THREE.MathUtils.degToRad(37)+pitchAdjust,yaw};
  }
  function placeCamera(p){
    camPose=p;const ratio=width/height;
    const spanH=p.span/ratio;
    camera.left=-p.span/2;camera.right=p.span/2;camera.top=spanH/2;camera.bottom=-spanH/2;
    const center=V(0,p.y,p.z),r=7;
    camera.position.copy(center).add(V(Math.cos(p.pitch)*Math.sin(p.yaw)*r,Math.sin(p.pitch)*r,Math.cos(p.pitch)*Math.cos(p.yaw)*r));
    camera.lookAt(center);camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
    camera.getWorldQuaternion(screenQ);
    tagRight.set(1,0,0).applyQuaternion(screenQ);tagUp.set(0,1,0).applyQuaternion(screenQ);
    metersPerPixel=p.span/width;
    canvas.dataset.cameraPose=JSON.stringify({span:+p.span.toFixed(3),yaw:+p.yaw.toFixed(3),pitch:+p.pitch.toFixed(3)});
  }
  function resize(w,h){
    width=Math.max(1,w);height=Math.max(1,h);
    const p=QUALITY[quality],dpr=Math.min(devicePixelRatio||1,p.dpr,Math.sqrt(p.pixels/(width*height)));
    renderer.setPixelRatio(dpr);renderer.setSize(width,height,false);
    if(camDuration)camTo=cameraProfile(desiredView);
    else placeCamera(cameraProfile(view));
  }
  function startCamera(type,duration=370){
    desiredView=type;camFrom=camPose||cameraProfile(view);camTo=cameraProfile(type);
    camStart=performance.now();camDuration=reduceMotion.matches?0:duration;
    if(!camDuration){view=type;placeCamera(camTo);}
    canvas.dataset.view=type;canvas.dataset.transition=camDuration?'moving':'still';
    roomWanted=type==='room'||introPending||!!(camDuration&&view==='room');
    lounge?.setVisible(roomWanted);
  }
  function updateCamera(now){
    if(camDuration){
      const t=clamp((now-camStart)/camDuration,0,1),u=ease(t),p={};
      for(const k of Object.keys(camTo))p[k]=THREE.MathUtils.lerp(camFrom[k],camTo[k],u);
      placeCamera(p);
      if(t>=1){
        camDuration=0;view=desiredView;canvas.dataset.transition='still';
        roomWanted=view==='room';lounge?.setVisible(roomWanted);introPending=false;
      }
    }
  }
  function ensureLounge(){
    if(lounge)return Promise.resolve(lounge);
    if(!loungePromise)loungePromise=createLounge3D({loader,scene,onInvalidate:loadingProgress}).then(asset=>{
      if(disposed){asset.dispose();return null;}
      lounge=asset;asset.setQuality(quality);asset.setVisible(roomWanted);
      canvas.dataset.loungeAssets=String(asset.propNames.length);canvas.dataset.loungeReady='true';
      if(introRequested&&!interacted&&!reduceMotion.matches&&lastState==='ready'&&desiredView==='cabinet'&&performance.now()-renderStart<2800){
        introPending=true;view='room';roomWanted=true;asset.setVisible(true);placeCamera(cameraProfile('room'));startCamera('cabinet',900);
      }
      introRequested=false;loadingProgress();return asset;
    }).catch(()=>{loungePromise=null;introRequested=false;canvas.dataset.loungeReady='false';loadingProgress();return null;});
    return loungePromise;
  }
  function setView(type='cabinet'){
    if(!['cabinet','room','controls'].includes(type))return desiredView;
    if(prize||demo)return desiredView;
    interacted=true;introRequested=false;introPending=false;yaw=0;pitchAdjust=0;zoomLevel=1;
    if(type==='room'){roomWanted=true;void ensureLounge();}
    startCamera(type);loadingProgress();return desiredView;
  }
  function resetCamera(){return setView('cabinet');}
  function orbit(dx=0,dy=0){
    if(prize||demo)return;
    interacted=true;introRequested=false;introPending=false;camDuration=0;view=desiredView;roomWanted=view==='room';lounge?.setVisible(roomWanted);
    yaw=clamp(yaw+dx*.004,-.36,.36);pitchAdjust=clamp(pitchAdjust+dy*.004,-.175,.12);
    // Scene and control hit boxes share this exact projection.
    placeCamera(cameraProfile(view));canvas.dataset.transition='still';loadingProgress();
  }
  function zoom(factor=1){
    if(prize||demo||!Number.isFinite(factor)||factor<=0)return;
    interacted=true;introRequested=false;introPending=false;camDuration=0;view=desiredView;roomWanted=view==='room';lounge?.setVisible(roomWanted);
    zoomLevel=clamp(zoomLevel*factor,.82,1.48);
    placeCamera(cameraProfile(view));canvas.dataset.transition='still';loadingProgress();
  }

  function updateDisplay(text) {
    if(!screenCanvas)return;
    const s=String(text||'JAZZ CLAW').slice(0,20);
    if(s===lastScreen)return;
    lastScreen=s;
    const ctx=screenCanvas.getContext('2d');
    ctx.fillStyle='#100f10';ctx.fillRect(0,0,512,144);
    ctx.fillStyle='#d49d52';ctx.textAlign='center';ctx.textBaseline='middle';
    let size=94;do{ctx.font=`bold ${size}px monospace`;if(ctx.measureText(s).width<480)break;size-=4;}while(size>20);
    ctx.shadowColor='#f5a02a';ctx.shadowBlur=8;ctx.fillText(s,256,73,480);ctx.shadowBlur=0;
    screenTexture.needsUpdate=true;
  }
  let goalText='JAZZ CLAW',stageKey='jazz-chord';

  function instantiate(template,token,stage,softSlot){
    const group=template.scene.clone(true);
    const color=new THREE.Color(labelColor(token,stage,palette));
    const materials=[],textures=[],mats=new Map();
    const morphs=[],ankles=[],arms=[];
    const anisotropy=Math.min(renderer.capabilities.getMaxAnisotropy(),isMobile?2:4);
    group.traverse(o=>{
      if(o.morphTargetInfluences?.length)morphs.push(o);
      if(o.name.startsWith('Ankle'))ankles.push(o);
      if(o.name.startsWith('Shoulder'))arms.push(o);
      if(!o.isMesh)return;
      o.castShadow=o.receiveShadow=QUALITY[quality].shadow;
      const cloneMat=source=>{
        if(mats.has(source))return mats.get(source);
        const name=source.name;
        if(!name.startsWith('Jacquard')&&!name.startsWith('Boucle')&&!name.startsWith('Topstitch'))return source;
        const mat=source.clone();
        if(name.startsWith('Boucle'))mat.color.copy(color);
        if(name.startsWith('Topstitch'))mat.color.copy(color).multiplyScalar(.52);
        if(name.startsWith('Jacquard')){
          const t=badgeTexture(source.map,token.label,anisotropy);
          mat.map=t;mat.color.set('#ffffff');textures.push(t);
        }
        mats.set(source,mat);materials.push(mat);return mat;
      };
      o.material=Array.isArray(o.material)?o.material.map(cloneMat):cloneMat(o.material);
    });
    const shadow=new THREE.Mesh(shadowGeometry,shadowMaterial);
    shadow.rotation.x=-Math.PI/2;
    shadow.renderOrder=0;toys.add(shadow,group);
    const t=tagTexture(token.label),tm=new THREE.SpriteMaterial({map:t,transparent:true,depthTest:false,depthWrite:false,toneMapped:false});
    textures.push(t);
    const tag=new THREE.Sprite(tm);
    tag.renderOrder=20;toys.add(tag);
    const body=createSoftBody({min:metrics.min,max:metrics.max,quality});
    return {token,group,shadow,tag,morphs,arms,ankles,materials,textures,anchor:V(),dropY:null,lastState:'settled',
      body,softSlot,softBindings:[],motionValid:false,lastPos:V(),velocity:V(),acceleration:V(),
      lastQ:new THREE.Quaternion(),lastOmega:V(),settleFrames:0,softSignature:'',vertexDrift:0};
  }

  async function setRound(choices,stageId,goal) {
    const revision=++roundRevision;
    const newSpecies=SPECIES[stageId]||'bear';
    const template=await load(newSpecies);
    if(disposed||contextLost||revision!==roundRevision)return false;
    species=newSpecies;stageKey=stageId;metrics=measurePlush(template);gripOffset=metrics.gripY+.289;
    toyScale=choices.length>=8?.73:choices.length>=6?.78:.87;
    goalText=typeof goal==='string'&&goal.trim()?goal:'JAZZ CLAW';
    updateDisplay(goalText);
    clearPrize();if(demo)endDemo(false);lastPrizeScreen=null;
    clearEntries();
    try{
      resetSoftTotals();softSamples=samplePlushVertices(template.scene);
      let slot=0;
      for(const token of choices)entries.set(token.id,instantiate(template,token,stageId,slot++));
      if(entries.size)deformer.configure(entries.values().next().value.body);
      toys.updateMatrixWorld(true);
      batchToyInstances();
      for(const e of entries.values())bindSingleToy(e);
      softAnimating=!reduceMotion.matches;
    }catch(error){clearEntries();throw error;}
    canvas.dataset.species=species;
    canvas.dataset.plushHeight=metrics.height.toFixed(3);
    canvas.dataset.plushGrip=gripOffset.toFixed(3);
    canvas.dataset.handoff='idle';
    if(firstRound){
      firstRound=false;renderStart=performance.now();introRequested=!reduceMotion.matches;void ensureLounge();
    }
    roundReady=true;loadingProgress();return true;
  }

  function batchToyInstances(){
    const groups=new Map();
    for(const e of entries.values())e.group.traverse(o=>{
      if(!o.isMesh||Array.isArray(o.material)||o.material.transparent||o.material.name.startsWith('Jacquard'))return;
      // Same authored node and local transform only. This preserves the
      // exact quantized GLB decode matrix in the shader's root coordinate map.
      const key=o.geometry.uuid+'|'+o.material.name+'|'+o.name;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({entry:e,object:o});
    });
    for(const objects of groups.values()){
      if(objects.length<2)continue;
      const first=objects[0].object,material=first.material.clone(),color=!!material.color;
      if(color)material.color.set('#ffffff');
      const mesh=new THREE.InstancedMesh(first.geometry,material,objects.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled=false;mesh.castShadow=mesh.receiveShadow=QUALITY[quality].shadow;
      // Per-instance matrices retain the real articulated rig, per-instance
      // colors keep the original palette, and morph texture retains squeezes.
      for(let i=0;i<objects.length;i++){
        const o=objects[i].object;
        if(color)mesh.setColorAt(i,o.material.color);
        if(o.morphTargetInfluences?.length)mesh.setMorphAt(i,o);
        o.visible=false;
      }
      mesh.morphTexture&&(mesh.morphTexture.needsUpdate=true);
      mesh.instanceColor&&(mesh.instanceColor.needsUpdate=true);
      toys.add(mesh);
      const soft=deformer.bindMesh(mesh,first,objects[0].entry.group,0,{instanced:true});
      material.dispose();
      instances.push({mesh,objects,color,morph:!!first.morphTargetInfluences?.length,soft});
    }
  }

  function updateToyInstances(){
    // Update only the current prize transforms, not a second simulation.
    toys.updateMatrixWorld(true);
    for(const {mesh,objects,color,morph,soft} of instances){
      let count=0;
      for(const {entry,object} of objects)if(entry.group.visible){
        mesh.setMatrixAt(count,object.matrixWorld);
        if(color)mesh.setColorAt(count,object.material.color);
        if(morph)mesh.setMorphAt(count,object);
        soft.slots.setX(count,entry.softSlot);
        count++;
      }
      mesh.count=count;
      mesh.instanceMatrix.needsUpdate=true;soft.slots.needsUpdate=true;
      if(color)mesh.instanceColor.needsUpdate=true;
      if(morph)mesh.morphTexture.needsUpdate=true;
    }
  }

  function clutch(ch,scale,world) {
    const bridge=nodes['Gantry.Bridge'],winch=nodes['Gantry.Winch'],cable=nodes['Lift.BraidedCable'];
    const head=nodes['Claw.Head'];
    const x=X(ch.x),z=Z(ch.z);
    bridge.position.z=z;winch.position.x=x;winch.position.z=z;
    cable.position.set(x,SOCKET,z);
    conduit?.update(x,z);
    // Domain simulation remains unchanged. Contact visuals use the actual
    // authored torso radius / grip elevation and the finite jaw sweep.
    const footprint=ch.held||ch.judgement?.item||topItemAt(world,ch.x,ch.z,ch.assist?1.3:1)?.item;
    const overlaps=footprint&&Math.hypot((X(footprint.x)-x)/(metrics.halfX*scale+.024),(Z(footprint.z)-z)/(metrics.halfZ*scale+.024))<1.25;
    const contact=FLOOR+scale*(overlaps||ch.held?gripOffset:.278);
    const ground=FLOOR+.275*scale;
    const h=Math.max(ground,contact+Math.max(0,ch.y-WORLD.H)*(REST_HEAD-contact)/(WORLD.Y-WORLD.H));
    const length=Math.max(.05,SOCKET-h);
    head.position.set(x+Math.sin(ch.sway)*length,h,z);
    head.scale.setScalar(scale);
    direction.copy(head.position).sub(cable.position);
    cable.quaternion.setFromUnitVectors(down,direction.clone().normalize());
    cable.scale.y=direction.length()/CABLE_LENGTH;
    head.quaternion.copy(cable.quaternion);
    let jawOpen=clamp(ch.open,0,1);
    if(ch.held||ch.judgement?.success&&ch.state==='closing')
      jawOpen=clamp(jawOpen+Math.max(0,metrics.radius-.084)*3.2,0,1);
    // Drive the exported clips with the engine's normalized progress.
    if(!clips?.apply(ch.state==='closing'?'Claw.Close':'Claw.Open',ch.state==='closing'?1-jawOpen:jawOpen)){
      for(const [name,o] of Object.entries(nodes)){
        if(name.startsWith('Claw.Finger')||name.startsWith('Claw.Elbow')){
          straight.setFromAxisAngle(zAxis,(name.startsWith('Claw.Finger')?.285:.055)*jawOpen);
          o.quaternion.copy(savedRotations.get(o)).multiply(straight);
        }
      }
    }
    return head;
  }

  function projectPoint(p){
    const a=p.clone().project(camera);
    return {x:(a.x*.5+.5)*width,y:(.5-a.y*.5)*height};
  }

  // All meshes retain their exact authored local-to-root transforms. Unique
  // labels stay unbatched; everything else keeps its original GPU instancing.
  function bindSingleToy(e){
    e.group.updateMatrixWorld(true);
    e.group.traverse(o=>{
      if(o.isMesh&&o.visible)e.softBindings.push(deformer.bindMesh(o,o,e.group,e.softSlot));
    });
  }
  function rebuildSoftBody(e){
    const previous=e.body;
    e.body=createSoftBody({min:metrics.min,max:metrics.max,quality});
    e.body.copyStateFrom(previous);e.motionValid=false;e.settleAge=0;e.asleep=false;e.softSignature='';
  }
  function samplePlushVertices(root){
    root.updateMatrixWorld(true);
    const inv=root.matrixWorld.clone().invert(),sample=[];
    root.traverse(o=>{
      if(!o.isMesh||!o.geometry.attributes.position)return;
      const p=o.geometry.attributes.position,m=inv.clone().multiply(o.matrixWorld),step=Math.max(1,Math.ceil(p.count/5));
      for(let i=0;i<p.count;i+=step)sample.push(V().fromBufferAttribute(p,i).applyMatrix4(m).toArray());
    });
    return sample;
  }
  const localSample=new Float32Array(3);
  function softPoint(e,x,y,z){
    const p=e.body.deformPoint(x,y,z,localSample);
    return V().fromArray(p).multiplyScalar(e.group.scale.x).applyQuaternion(e.group.quaternion).add(e.group.position);
  }
  function updateToyAnchors(e){
    e.anchor.copy(softPoint(e,0,.102,.088));
    if(e.tag.visible&&e.tagPoint)e.tag.position.copy(softPoint(e,...e.tagPoint)).addScaledVector(tagUp,e.tagOffset);
  }
  function getJawPose(head,claw){
    const held=!!claw.held;
    if(!held&&claw.state!=='closing')return null;
    const strength=held?Math.max(.35,1-claw.open):clamp((1-claw.open)*1.5,0,1);
    if(strength<.05)return null;
    // The three nitrile pad centers are transformed by the original rig's
    // jaw clips. Read their actual spread/height instead of assuming a
    // predetermined squeeze fraction for a named animation state.
    head.updateMatrixWorld(true);
    const axis=V(0,1,0).applyQuaternion(head.quaternion),pads=padMeshes.map(({mesh,center})=>mesh.localToWorld(center.clone()));
    let center=V(),spread=.06*toyScale;
    if(pads.length===3){
      for(const p of pads)center.add(p);center.divideScalar(pads.length);
      spread=pads.reduce((sum,p)=>sum+p.clone().sub(center).projectOnPlane(axis).length(),0)/pads.length-.005*toyScale;
    }else{
      center=head.localToWorld(V(0,-.289,0));
      spread=toyScale*THREE.MathUtils.lerp(.046,.10,claw.open);
    }
    // Jaw normals extend along the line from the pad centroid. The physical
    // constraint acts radially within the finite rubber contact band.
    const radial=pads.length===3?pads[0].clone().sub(center).projectOnPlane(axis).normalize():V(1,0,0).applyQuaternion(head.quaternion);
    return {center,axis,radial,gap:Math.max(.025*toyScale,spread),strength};
  }
  function solveToy(e,{floor=null,jawPose=null,neighbors=[],force=false,impact=false}={}){
    const g=e.group,body=e.body,scale=Math.max(.1,g.scale.x),invQ=g.quaternion.clone().invert(),reduced=reduceMotion.matches;
    const toLocal=p=>p.clone().sub(g.position).applyQuaternion(invQ).divideScalar(scale);
    const normalLocal=v=>v.clone().applyQuaternion(invQ);
    const dt=clamp(drawDt,1/240,.1),nowValid=e.motionValid&&softFrameGap<.25;
    const delta=g.position.clone().sub(e.lastPos),moved=!e.motionValid||delta.lengthSq()>1e-8||1-Math.abs(e.lastQ.dot(g.quaternion))>1e-7;
    const omega=V(),angularAccel=V();
    if(nowValid){
      const v=delta.divideScalar(Math.max(dt,.008)).clampLength(0,2.8);
      e.acceleration.lerp(v.clone().sub(e.velocity).divideScalar(Math.max(dt,.008)).clampLength(0,30),.46);
      e.velocity.copy(v);
      const q=e.lastQ.clone().invert().multiply(g.quaternion).normalize();
      if(q.w<0)q.set(-q.x,-q.y,-q.z,-q.w);
      const angle=2*Math.acos(clamp(q.w,-1,1)),sin=Math.sqrt(Math.max(0,1-q.w*q.w));
      if(sin>1e-5)omega.set(q.x,q.y,q.z).multiplyScalar(angle/(sin*Math.max(dt,.008))).clampLength(0,14);
      angularAccel.copy(omega).sub(e.lastOmega).divideScalar(Math.max(dt,.008)).clampLength(0,55);
      e.lastOmega.copy(omega);
    }else{
      e.velocity.set(0,0,0);e.acceleration.set(0,0,0);e.lastOmega.set(0,0,0);
    }
    e.lastPos.copy(g.position);e.lastQ.copy(g.quaternion);e.motionValid=true;
    const accel=e.acceleration.clone().applyQuaternion(invQ).divideScalar(scale);
    if(impact)accel.y=clamp(accel.y+18,-35,35);
    const gravity=normalLocal(V(0,-9.81/scale,0));
    const plane=floor==null?null:{normal:normalLocal(V(0,1,0)).toArray(),offset:(floor-g.position.y)/scale};
    let jaw=null;
    if(jawPose){
      const center=toLocal(jawPose.center),axis=normalLocal(jawPose.axis),radial=normalLocal(jawPose.radial);
      // Avoid squeezing every choice just because the head is closing.
      // Gate by actual horizontal overlap and local vertical pad band.
      if(Math.hypot(center.x/(metrics.halfX+.05),center.z/(metrics.halfZ+.05))<1.13&&Math.abs(center.y-metrics.gripY)<.13){
        const u=V(1,0,0).projectOnPlane(axis).normalize(),v=axis.clone().cross(u);
        jaw={center:center.toArray(),axis:axis.toArray(),angle:Math.atan2(radial.dot(v),radial.dot(u)),
          gap:clamp(jawPose.gap/scale,.025,.13),radius:Math.max(.065,metrics.height*.4),strength:jawPose.strength};
      }
    }
    // Neighbor exclusion is a broad-phase ellipsoid matching the authored
    // mantle. It supplies actual particle contacts, never offsets item.x/z.
    const contacts=[];
    for(const [,other] of neighbors){
      if(other===e||!other.group.visible)continue;
      if(g.position.distanceToSquared(other.group.position)>(metrics.radius*3.2*scale)**2)continue;
      const center=V(0,metrics.gripY,0).multiplyScalar(other.group.scale.x).applyQuaternion(other.group.quaternion).add(other.group.position);
      contacts.push({center:toLocal(center).toArray(),radii:[metrics.halfX*1.15,metrics.height*.40,metrics.halfZ*1.15],strength:.65});
    }
    const planes=[];
    if(floor===FLOOR){
      for(const [n,offset] of [[V(1,0,0),-.45],[V(-1,0,0),-.45],[V(0,0,1),-.287],[V(0,0,-1),-.287]]){
        const d=(offset-n.dot(g.position))/scale;
        if(d>-metrics.radius*2)planes.push({normal:normalLocal(n).toArray(),offset:d});
      }
    }
    const signature=JSON.stringify([jaw?.center.map(x=>Math.round(x*1000)),jaw?Math.round(jaw.gap*1000):0,jaw?Math.round(jaw.strength*100):0,
      plane?Math.round(plane.offset*1000):null,contacts.map(c=>c.center.map(v=>Math.round(v*1000))),planes.map(c=>Math.round(c.offset*1000))]);
    const contactChanged=signature!==e.softSignature;e.softSignature=signature;
    const dynamic=force||moved||contactChanged||!!jaw||impact||accel.lengthSq()>.08||omega.lengthSq()>.01;
    if(dynamic){e.settleAge=0;e.asleep=false;if(body.stats.sleeping)body.wake();}
    else e.settleAge=(e.settleAge||0)+dt;
    if(!dynamic&&(e.asleep||body.stats.sleeping)){
      e.asleep=true;return;
    }
    const before=body.stats.steps;
    // Reduced motion snaps to a small, static physically solved pose without
    // maintaining an animation loop. Normal mode advances fixed substeps.
    if(reduced){
      if(!dynamic&&e.reducedSolved)return;
      body.reset();
      body.step(1/30,{gravity:gravity.toArray(),floor:plane,jaw,contacts,planes});
      e.reducedSolved=true;e.asleep=true;
    }else{
      body.step(softFrameGap>.25?Math.min(dt,1/30):dt,{gravity:gravity.toArray(),acceleration:accel.toArray(),
        angularVelocity:omega.toArray(),angularAcceleration:angularAccel.toArray(),floor:plane,jaw,contacts,planes});
      // Resting toys eventually stop even with minute numerical contact
      // jitter: only static parameters for >1.7s can park a compressed cage.
      e.asleep=!dynamic&&(body.stats.sleeping||e.settleAge>1.7);
      if(!e.asleep)softAnimating=true;
    }
    const stats=body.stats;
    if(stats.steps!==before||reduced){
      softTotals.steps+=reduced?stats.steps:Math.max(0,stats.steps-before);
      softTotals.jawHits+=stats.contactsJaw;softTotals.floorHits+=stats.contactsFloor;softTotals.neighborHits+=stats.contactsNeighbor;
      let drift=0;
      for(const point of softSamples){
        const p=body.deformPoint(...point,localSample);
        drift=Math.max(drift,Math.hypot(p[0]-point[0],p[1]-point[1],p[2]-point[2]));
      }
      e.vertexDrift=drift;
      softTotals.peakVertex=Math.max(softTotals.peakVertex,drift);
      softTotals.peakStrain=Math.max(softTotals.peakStrain,stats.maxStrain);
      softTotals.peakDisplacement=Math.max(softTotals.peakDisplacement,stats.maxDisplacement);
      deformer.update(e.softSlot,body);
    }
  }
  function updateSoftDiagnostics(){
    const all=[...entries.values(),...(prize?[prize.entry]:[])],reduced=reduceMotion.matches;
    let particles=0,constraints=0,active=0,sleep=0,floor=0,jaw=0,neighbor=0,walls=0,displacement=0,strain=0,vertex=0,minVolume=1;
    for(const e of all){
      const s=e.body.stats;particles+=s.particles;constraints+=s.constraints;
      if(e.group.visible){
        if(e.asleep||s.sleeping||reduced)sleep++;else active++;
        floor+=s.contactsFloor;jaw+=s.contactsJaw;neighbor+=s.contactsNeighbor;walls+=s.contactsWalls||0;minVolume=Math.min(minVolume,s.minVolumeRatio);
        displacement=Math.max(displacement,s.maxDisplacement);strain=Math.max(strain,s.maxStrain);vertex=Math.max(vertex,e.vertexDrift||0);
      }
    }
    const r=n=>Number.isFinite(n)?n.toFixed(6):'0';
    const fields={softQuality:quality,softMode:reduced?'reduced':active?'active':'sleeping',softBodies:all.length,softParticles:particles,
      softActive:active,softSleeping:sleep,softConstraints:constraints,softVolumeMin:r(minVolume),softSteps:softTotals.steps,softStrain:r(strain),softDisplacement:r(displacement),softVertex:r(vertex),
      softFloorContacts:floor,softJawContacts:jaw,softNeighborContacts:neighbor,softWallContacts:walls,softPeakStrain:r(softTotals.peakStrain),
      softPeakDisplacement:r(softTotals.peakDisplacement),softPeakVertex:r(softTotals.peakVertex),
      softJawHits:softTotals.jawHits,softFloorHits:softTotals.floorHits,softNeighborHits:softTotals.neighborHits};
    for(const [k,v] of Object.entries(fields))if(canvas.dataset[k]!==String(v))canvas.dataset[k]=String(v);
  }

  function placeEntry(entry,item,claw,head) {
    const grabbed=item.state==='held';
    const releasing=item.state==='chute';
    const falling=item.state==='falling';
    let y=FLOOR+Math.max(0,item.y)*.0074;
    const g=entry.group;
    g.scale.setScalar(toyScale);
    g.rotation.set(0,0,0);

    if(grabbed){
      vector.set(0,-gripOffset*toyScale,0).applyQuaternion(head.quaternion).add(head.position);
      if(entry.lastState!=='held'&&entry.lastState!=='chute'){
        entry.graspOffset=g.position.clone().sub(vector);
        entry.graspOffset.y=0;entry.graspOffset.clampLength(0,metrics.radius*.32);
      }
      if(entry.graspOffset){
        entry.graspOffset.multiplyScalar(Math.exp(-12*drawDt));vector.add(entry.graspOffset);
      }
      g.position.copy(vector);g.quaternion.copy(head.quaternion);
      entry.dropY=g.position.y;
    }else if(releasing){
      // Match fall origin to actual grip rather than teleporting into the
      // receiver. The subsequent 0.98s animated clone handles the chute.
      const t=clamp((claw.t-.12)/.18,0,1);
      const start=entry.dropY??(REST_HEAD-gripOffset*toyScale);
      g.position.set(X(claw.x),THREE.MathUtils.lerp(start,FLOOR-.065,t*t),Z(claw.z));
      g.rotation.z=claw.sway*(1-t)-.34*t*t;

    }else {
      if(falling&&entry.dropY!=null){y=Math.max(FLOOR,Math.min(entry.dropY,entry.dropY-Math.max(0,item.fallFrom-item.y)*.0074));}
      if(!falling)entry.dropY=null;
      g.position.set(X(item.x),y,Z(item.z));g.rotation.y=clamp(item.tilt||0,-.26,.26)*.22;
    }
    if(!grabbed&&!releasing)g.position.y=Math.max(FLOOR-metrics.minY*toyScale,g.position.y);
    // No procedural squash or preset morph in this path. The simulated
    // cage supplies vertex deformation while the teaching engine owns root motion.
    for(const o of entry.morphs)for(let i=0;i<o.morphTargetInfluences.length;i++)o.morphTargetInfluences[i]=0;
    entry.impact=entry.lastState==='falling'&&!falling;
    entry.lastState=item.state;
    entry.shadow.position.set(g.position.x,FLOOR+.0017,g.position.z);
    const s=.25*toyScale;
    entry.shadow.scale.set(s,s*.8,1);
    entry.shadow.visible=!releasing && g.position.y<FLOOR+.22;

    // A discreet, high-contrast nameplate complements embroidered badges
    // at phone widths and stays readable for multi-character chord symbols.
    const pxW=clamp(18+entry.token.label.length*10,28,entries.size>=8?Math.max(30,width*.147):Math.max(40,width*.2));
    const showTag=!grabbed&&!releasing;
    entry.tag.visible=showTag;
    if(showTag){
      const far=item.z>30;
      const speciesHeight=species==='bunny'?.294:species==='bear'?.2415:species==='cat'?.2654:.2687;
      // The back row nameplate sits just above its ears; the front row label
      // below its feet. Neither obscures the other row's plush or label.
      entry.tagPoint=[0,far?speciesHeight:0,far?.005:.093];
      entry.tagOffset=metersPerPixel*(far?12:-10);
      entry.tag.scale.set(pxW*metersPerPixel,21*metersPerPixel,1);
    }
    g.visible=item.delay<=0&&item.state!=='gone';
    if(!g.visible){entry.shadow.visible=false;entry.tag.visible=false;}
  }

  function clearPrize(){
    if(!prize)return;
    const e=prize.entry;toys.remove(e.group,e.shadow,e.tag);
    for(const bound of e.softBindings)bound.dispose();
    deformer.clear(e.softSlot);
    for(const mat of e.materials)mat.dispose();
    for(const tex of e.textures)tex.dispose();
    e.tag.material.dispose();prize=null;
    canvas.dataset.handoff='idle';
  }
  function notify(type,detail={}){
    if(disposed||contextLost)return 0;
    if(type==='prize'&&detail.token){
      clearPrize();
      const source=entries.get(detail.token.id),template=templates.get(species);
      if(!template||reduceMotion.matches){
        flashTimer=performance.now()+650;flashColor='#c4eea5';loadingProgress();return 0;
      }
      const e=instantiate(template,detail.token,stageKey,17);e.tag.visible=false;e.shadow.visible=false;
      bindSingleToy(e);
      if(source){e.body.copyStateFrom(source.body);deformer.update(e.softSlot,e.body);}
      const start=source?.group.position?.toArray()||[X(detail.item?.x??10),FLOOR-.06,Z(detail.item?.z??9)];
      if(start[1]>FLOOR+.6||start[1]<FLOOR-.2)start[1]=FLOOR-.045;
      prize={entry:e,start,t0:performance.now(),duration:handoffDuration,previous:desiredView,lastProgress:0};
      e.group.position.fromArray(start);e.group.scale.setScalar(toyScale*.94);
      if(desiredView!=='controls'){yaw=0;pitchAdjust=0;zoomLevel=1;startCamera('controls',220);}
      flashTimer=prize.t0+handoffDuration+260;flashColor='#b8efbc';
      canvas.dataset.handoff='chute';loadingProgress();return handoffDuration;
    }
    if(type==='correct'||type==='incorrect'||type==='miss'||type==='start'||type==='complete'){
      flashTimer=performance.now()+(type==='complete'?900:650);
      flashColor=type==='correct'||type==='complete'?'#b8efbc':type==='start'?'#fbe5b0':'#f0b68f';loadingProgress();
    }
    return 0;
  }
  function updatePrize(now){
    if(!prize)return;
    // On slow or briefly stalled devices still render the chute, receiver
    // and collection phases in order. Normal 30fps cadence stays wall-time.
    let p=Math.min(clamp((now-prize.t0)/prize.duration,0,1),prize.lastProgress+.27);
    if(p>=1&&prize.lastProgress<.84)p=.91;
    const q=prizePath(prize.start,p,toyScale*.94);
    const e=prize.entry,g=e.group;
    g.position.set(q.x,q.y,q.z);g.rotation.set(q.tilt,0,0);g.scale.setScalar(q.scale);
    e.shadow.visible=e.tag.visible=false;g.visible=true;
    solveToy(e,{floor:p>=.44&&p<.84?.16:null,force:true,impact:p>=.44&&prize.lastProgress<.44});
    prize.lastProgress=p;
    lastPrizeScreen=projectPoint(softPoint(e,0,.09,0));
    canvas.dataset.handoff=p<.44?'chute':p<.84?'receiver':'collect';
    const flapTime=clamp((p-.47)/.53,0,1);
    clips?.apply('Prize.Flap',flapTime);
    if(p>=1)finishHandoff();
  }
  // Adapter uses this only at a bounded timeout/offscreen fallback; it must
  // never strand the prize or leave a stale handoff lock after grading.
  function finishHandoff(){
    if(!prize)return;
    const previous=prize.previous,q=prizePath(prize.start,1,toyScale*.94);
    const g=prize.entry.group;g.position.set(q.x,q.y,q.z);g.rotation.set(q.tilt,0,0);g.scale.setScalar(q.scale);
    lastPrizeScreen=projectPoint(softPoint(prize.entry,0,.09,0));
    clearPrize();canvas.dataset.handoff='complete';
    clips?.apply('Prize.Flap',1);deformer.flush();
    if(previous!=='controls')startCamera(previous,220);
    loadingProgress();
  }
  function updateFlash(now){
    const amount=clamp((flashTimer-now)/650,0,1);
    if(amount>0){
      insideLight.color.set(flashColor);insideLight.intensity=1.2+amount*.9;
      for(const [mat,base] of lights){mat.emissiveIntensity=base.power*(1+.6*amount);}
    }else{
      insideLight.color.set('#ffe6bb');insideLight.intensity=1.2;
      for(const [mat,base] of lights){if(base.color)mat.emissive.copy(base.color);mat.emissiveIntensity=base.power;}
    }
  }
  function setWorldVisible(show){
    if(machine)machine.scene.visible=show;
    for(const m of staticBatches)m.visible=show;
    toys.visible=show;
  }
  let demoLoading=false;
  async function showDemo(){
    if(demo||demoLoading||prize||disposed)return false;
    demoLoading=true;interacted=true;introRequested=false;canvas.dataset.demo='loading';
    try{
      if(!demoPromise)demoPromise=loader.loadAsync(new URL('first-chord.glb',ASSETS).href).then(m=>{
        if(disposed){disposeSceneResources(m.scene);throw Error('Renderer disposed');}
        demoModel=m;demoModel.scene.visible=false;scene.add(m.scene);return m;
      }).catch(err=>{demoPromise=null;throw err;});
      const m=await demoPromise;
      if(disposed||contextLost)return false;
      const clip=m.animations.find(a=>a.name==='Catch.B');if(!clip)throw Error('Catch.B clip missing');
      const mixer=new THREE.AnimationMixer(m.scene),action=mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce,1);action.clampWhenFinished=true;action.play();mixer.setTime(0);
      demo={mixer,action,start:performance.now(),duration:clip.duration*1000,previous:desiredView};
      yaw=0;pitchAdjust=0;zoomLevel=1;startCamera('cabinet',180);setWorldVisible(false);m.scene.visible=true;
      canvas.dataset.demo='playing';loadingProgress();return true;
    }catch(error){canvas.dataset.demo='unavailable';return false;}
    finally{demoLoading=false;}
  }
  function endDemo(restore=true){
    if(!demo)return;
    const previous=demo.previous;demo.action.stop();demo.mixer.uncacheRoot(demoModel.scene);demoModel.scene.visible=false;demo=null;
    setWorldVisible(true);canvas.dataset.demo='idle';
    if(restore&&previous!=='cabinet')startCamera(previous,180);
    loadingProgress();
  }
  function updateControlPoints(){
    controlsPoints=[];
    const specs=[['joystick','Joystick.Foot',.165,.5],['grab','Button.Bezel',.09,.04]];
    for(const [type,nodeName,ys,dy] of specs){
      const node=nodes[nodeName];if(!node)continue;
      const b=new THREE.Box3().setFromObject(node);
      if(b.isEmpty())continue;
      let l=Infinity,r=-Infinity,t=Infinity,bot=-Infinity;
      for(const x of [b.min.x,b.max.x])for(const y of [b.min.y,b.max.y])for(const z of [b.min.z,b.max.z]){
        const p=projectPoint(V(x,y,z));l=Math.min(l,p.x);r=Math.max(r,p.x);t=Math.min(t,p.y);bot=Math.max(bot,p.y);
      }
      if(bot<0||t>height||r<0||l>width)continue;
      const cx=(l+r)/2,cy=(t+bot)/2,hw=Math.max(21,(r-l)/2+5),hh=Math.max(18,(bot-t)/2+5);
      controlsPoints.push({type,x:clamp(cx,0,width),y:clamp(cy,0,height),l:cx-hw,r:cx+hw,t:cy-hh,b:cy+hh});
    }
    canvas.dataset.controls=JSON.stringify(controlsPoints.map(({type,x,y})=>({type,x:Math.round(x),y:Math.round(y)})));
  }
  function hitControl(x,y){
    if(demo||prize||camDuration||introRequested)return null;
    // Don't intercept a prize label occupying a partially clipped joystick
    // target at the close framing. The controls camera has full hit areas.
    if(points.some(p=>p.tagX!=null&&Math.abs(x-p.tagX)<=p.tagWidth/2&&Math.abs(y-p.tagY)<=11))return null;
    for(const p of controlsPoints)if(x>=p.l&&x<=p.r&&y>=p.t&&y<=p.b&&y>=0&&y<=height)return p.type;
    return null;
  }
  function isAnimating(){
    return !!(introRequested||camDuration||prize||demo||performance.now()<flashTimer||(!reduceMotion.matches&&softAnimating));
  }

  function render(world,claw,input={},target=null){
    if(disposed||contextLost||!roundReady||!world||!claw)return false;
    const now=performance.now();
    softFrameGap=(now-(lastDraw||now-16))/1000;drawDt=clamp(softFrameGap,.001,.1);lastDraw=now;
    canvas.dataset.clawPosition=JSON.stringify({x:+claw.x.toFixed(2),z:+claw.z.toFixed(2),state:claw.state});
    lastState=claw.state;if(claw.state!=='ready'||target){interacted=true;introRequested=false;}
    if(introRequested&&now-renderStart>2800)introRequested=false;
    updateCamera(now);updateFlash(now);
    if(demo){
      const t=(now-demo.start);
      demo.mixer.setTime(Math.min(t,demo.duration)/1000);
      aimRing.visible=aimDot.visible=false;if(ringAsset)ringAsset.group.visible=false;conduit?.setVisible?.(false);
      renderer.render(scene,camera);
      points=[];controlsPoints=[];canvas.dataset.hits='[]';canvas.dataset.controls='[]';
      if(t>=demo.duration)endDemo();
      return true;
    }
    conduit?.setVisible?.(true);
    const head=clutch(claw,toyScale,world);
    const joy=nodes['Joystick.Gimbal'],button=nodes['Button.Plunger'],flap=nodes['Hinge.X'];
    if(joy){
      const dx=clamp(input.dx||0,-1,1),dz=clamp(input.dz||0,-1,1);
      if(clips?.apply(dx>=0?'Joystick.Right':'Joystick.Left',Math.abs(dx))){
        tempQ.copy(joy.quaternion);
        if(clips.apply(dz>=0?'Joystick.Back':'Joystick.Front',Math.abs(dz)))joy.quaternion.premultiply(tempQ);
      }else {joy.rotation.x=-dz*.24;joy.rotation.z=-dx*.24;}
    }
    if(button&&!clips?.apply('Button.Press',claw.state==='dropping'?clamp(claw.t/.24,0,1):0))button.position.y=.019-(claw.state==='dropping'&&claw.t<.3?.0105*Math.sin(Math.PI*clamp(claw.t/.3,0,1)):0);
    if(!prize&&flap&&!clips?.apply('Prize.Flap',claw.state==='releasing'?clamp(claw.t/.3,0,1)*.35:0))flap.rotation.x=claw.state==='releasing'?.60*Math.sin(Math.PI*clamp(claw.t/.3,0,1)):0;
    const canAim=(claw.state==='ready'||claw.state==='moving')&&!prize;
    const under=canAim?topItemAt(world,claw.x,claw.z,claw.assist?1.3:1):null;
    aimRing.position.set(X(claw.x),FLOOR+.004,Z(claw.z));aimDot.position.copy(aimRing.position);
    aimRing.visible=aimDot.visible=canAim&&!ringAsset;
    aimMaterial.color.set(under?'#fff0bd':'#e9b76f');
    if(ringAsset){
      ringAsset.group.position.copy(aimRing.position);ringAsset.group.scale.setScalar(.64);
      ringAsset.group.visible=canAim;ringAsset.setColor(under?'#fff0bd':'#e9b76f');
    }
    for(const e of entries.values()){e.group.visible=e.shadow.visible=e.tag.visible=false;}
    const active=[];

    for(const item of world.items){
      const e=entries.get(item.app.id);
      if(!e)continue;
      placeEntry(e,item,claw,head);
      if(prize&&item.app.id===prize.entry.token.id){e.group.visible=e.shadow.visible=e.tag.visible=false;}
      active.push([item,e]);
    }
    const drawStart=performance.now(),wasSoftAnimating=softAnimating;softAnimating=false;
    const jawPose=getJawPose(head,claw);
    for(const [item,e] of active){
      if(!e.group.visible){e.motionValid=false;continue;}
      solveToy(e,{floor:item.state==='chute'?null:FLOOR,jawPose,
        neighbors:active,force:item.state!=='settled',impact:e.impact});
      updateToyAnchors(e);
    }
    updateDisplay(target?.label||under?.item?.app?.token?.label||goalText);
    updateToyInstances();
    updatePrize(now);
    updateSoftDiagnostics();
    deformer.flush();
    if(softAnimating&&!wasSoftAnimating&&!reduceMotion.matches)loadingProgress();
    renderer.render(scene,camera);
    const cost=performance.now()-drawStart;
    if(currentProfile==='auto'&&quality!=='low'&&isMobile&&softFrameGap<.25&&softFrameGap>.055&&cost>22&&claw.state!=='ready'){
      if(++slowFrames>=18){slowFrames=0;applyQuality('low');}
    }else slowFrames=Math.max(0,slowFrames-1);
    updateControlPoints();
    // Interaction always uses the actual visual projection (never the old
    // 2D perspective). Left/right/up/down and list selection stay identical.
    points=[];
    for(const [item,e] of ((introRequested||introPending)?[]:active)) {
      if(!e.group.visible||item.state==='held'||item.state==='chute'||item.state==='falling')continue;
      const a=projectPoint(e.anchor),t=e.tag.visible?projectPoint(e.tag.position):null;
      const h=species==='bunny'?.292:species==='bear'?.241:species==='cat'?.25:.259;
      const top=projectPoint(softPoint(e,0,h,.005));
      const base=projectPoint(softPoint(e,0,0,.087));
      const rad=.111*toyScale/metersPerPixel;
      const bbox={l:a.x-rad,r:a.x+rad,t:top.y-5,b:base.y+7};
      if(t){const tw=e.tag.scale.x/(2*metersPerPixel);bbox.l=Math.min(bbox.l,t.x-tw);bbox.r=Math.max(bbox.r,t.x+tw);bbox.b=Math.max(bbox.b,t.y+10);}
      points.push({tokenId:item.app.id,label:item.app.token.label,x:Math.round(t?.x??a.x),y:Math.round(t?.y??a.y),bodyX:a.x,bodyY:a.y,worldX:item.x,worldZ:item.z,bbox,tagX:t?.x,tagY:t?.y,tagWidth:t?e.tag.scale.x/metersPerPixel:0});
    }
    const out=JSON.stringify(points.map(p=>({tokenId:p.tokenId,label:p.label,x:p.x,y:p.y,worldX:p.worldX,worldZ:p.worldZ})));
    if(out!==serialized||canvas.dataset.hits!==out){serialized=out;canvas.dataset.hits=out;}
    canvas.dataset.triangles=String(renderer.info.render.triangles);
    canvas.dataset.drawCalls=String(renderer.info.render.calls);
    return true;
  }

  function hit(x,y){
    if(prize||demo||introPending||introRequested)return null;interacted=true;
    // Label regions take precedence so the far row is never hidden behind
    // an overlapping front toy in the tap map.
    for(const p of points)if(p.tagX!=null&&Math.abs(x-p.tagX)<=p.tagWidth/2&&Math.abs(y-p.tagY)<=11)
      return {x:p.worldX,z:p.worldZ};
    let nearest=null,best=Infinity;
    for(const p of points){
      const r=p.bbox;if(x<r.l||x>r.r||y<r.t||y>r.b)continue;
      const d=(x-p.bodyX)**2+(y-p.bodyY)**2;
      if(d<best){best=d;nearest=p;}
    }
    if(nearest)return {x:nearest.worldX,z:nearest.worldZ};
    return null;
  }

  function getAimPoints(){return points.map(p=>({tokenId:p.tokenId,label:p.label,x:p.x,y:p.y,worldX:p.worldX,worldZ:p.worldZ}));}
  return {setRound,resize,render,hit,getAimPoints,dispose,setQuality,getQuality:()=>quality,getQualityMode:()=>currentProfile,
    isAnimating,setView,getView:()=>desiredView,resetCamera,orbit,zoom,hitControl,notify,showDemo,isDemo:()=>!!(demo||demoLoading),
    getHandoffPoint:()=>lastPrizeScreen,isHandoffActive:()=>!!prize,finishHandoff};
}
