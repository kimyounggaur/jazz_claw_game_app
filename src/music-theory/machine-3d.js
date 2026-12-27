// Live model presentation only. All prize probabilities, collisions, timing,
// curriculum and progress stay in the existing learning engine.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD, topItemAt } from '../world.js';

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
  const isMobile = matchMedia('(pointer: coarse)').matches || innerWidth < 720 || (navigator.deviceMemory && navigator.deviceMemory <= 4);
  const maxDpr=isMobile?1.3:1.65;
  const maxPixels=isMobile?420000:850000;
  function lost(event) {
    event.preventDefault();contextLost=true;
    if(!disposed)onFailure(new Error('WebGL context lost'));
  }
  canvas.addEventListener('webglcontextlost',lost,false);
  const loadingProgress=()=>{if(!disposed&&!contextLost)onInvalidate();};

  function clearEntries(){
    for(const b of instances){toys.remove(b.mesh);b.mesh.dispose();b.mesh.material.dispose();}
    instances.length=0;
    for(const e of entries.values()){
      toys.remove(e.group,e.shadow,e.tag);
      for(const mat of e.materials)mat.dispose();
      for(const t of e.textures)t.dispose();
      e.tag.material.dispose();
    }
    entries.clear();points=[];
  }

  function dispose() {
    if(disposed)return;
    disposed=true;roundRevision++;controller.abort();
    canvas.removeEventListener('webglcontextlost',lost);
    clearEntries();
    for(const b of staticBatches) b.geometry.dispose();
    if(machine)disposeSceneResources(machine.scene);
    for(const template of templates.values())disposeSceneResources(template.scene);
    templates.clear();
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
    const inside=new THREE.PointLight('#ffe6bb',1.2,1.6,2);
    inside.position.set(0,1.42,.31);scene.add(inside);
    const [m,p]=await Promise.all([load('machine'),fetch(new URL('palette.json',ASSETS),{signal:controller.signal}).then(r=>r.ok?r.json():{}).catch(()=>({}))]);
    if(disposed||contextLost)throw new Error('Renderer unavailable');
    machine=m;palette=p;scene.add(machine.scene);
    machine.scene.traverse(o=>{
      if(o.isMesh)for(const mat of Array.isArray(o.material)?o.material:[o.material]){
        // A subtle clear glass tint, no order-dependent fog in front of labels.
        if(mat.name.startsWith('Low iron window')){mat.opacity=.025;mat.transparent=true;mat.depthWrite=false;}
        if(mat.name.startsWith('Receiver clear acrylic')){mat.opacity=.11;mat.transparent=true;mat.depthWrite=false;}
        if(mat.name.startsWith('Polished glass edges')){mat.depthWrite=false;}
        if(mat.metalness>.75&&mat.roughness<.26)mat.roughness=.28;
        if(mat.map)mat.map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
      }
    });
    for(const name of ['Gantry.Bridge','Gantry.Winch','Lift.BraidedCable','Lift.CoiledConduit','Claw.Head',
      'Claw.Finger.Back','Claw.Finger.L','Claw.Finger.R','Claw.Elbow.Back','Claw.Elbow.L','Claw.Elbow.R',
      'Joystick.Gimbal','Button.Plunger','Hinge.X','Display.LED.Cmaj7','Display.Lens']){
      const node=findNode(machine.scene,name);
      if(node){nodes[name]=node;savedRotations.set(node,node.quaternion.clone());}
    }
    for(const name of ['Claw.Head','Gantry.Bridge','Gantry.Winch','Lift.BraidedCable']){
      if(!nodes[name])throw new Error('Missing machine rig: '+name);
    }
    // Bake static cabinet primitives with like materials into draw batches.
    batchStaticCabinet();
    shadowTexture=shadowMap();
    shadowMaterial=new THREE.MeshBasicMaterial({map:shadowTexture,transparent:true,depthWrite:false});
    shadowGeometry=new THREE.PlaneGeometry(1,1);
    aimMaterial=new THREE.MeshBasicMaterial({color:'#ffd38c',opacity:.88,transparent:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false});
    aimRing=new THREE.Mesh(new THREE.RingGeometry(.069,.073,36),aimMaterial);aimRing.rotation.x=-Math.PI/2;
    aimDot=new THREE.Mesh(new THREE.CircleGeometry(.0053,20),aimMaterial);aimDot.rotation.x=-Math.PI/2;
    scene.add(aimRing,aimDot);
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

  function resize(w,h){
    width=Math.max(1,w);height=Math.max(1,h);
    const ratio=width/height;
    const dpr=Math.min(devicePixelRatio||1,maxDpr,Math.sqrt(maxPixels/(width*height)));
    renderer.setPixelRatio(dpr);
    renderer.setSize(width,height,false);
    // Fixed front-leaning view. Fit the whole cabinet width while placing the
    // prize chamber, including both rows, inside the mobile viewport.
    const spanW=Math.max(1.14,1.05*ratio);
    const spanH=spanW/ratio;
    camera.left=-spanW/2;camera.right=spanW/2;
    camera.top=spanH/2;camera.bottom=-spanH/2;
    const center=V(0,.984,.025);
    const pitch=THREE.MathUtils.degToRad(37);
    camera.position.copy(center).add(V(0,Math.sin(pitch)*3.7,Math.cos(pitch)*3.7));
    camera.lookAt(center);camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
    camera.getWorldQuaternion(screenQ);
    tagRight.set(1,0,0).applyQuaternion(screenQ);tagUp.set(0,1,0).applyQuaternion(screenQ);
    metersPerPixel=spanW/width;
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
  let goalText='JAZZ CLAW';

  function instantiate(template,token,stage){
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
    return {token,group,shadow,tag,morphs,arms,ankles,materials,textures,anchor:V(0,0,0),lastY:0,dropY:null};
  }

  async function setRound(choices,stageId,goal) {
    const revision=++roundRevision;
    const newSpecies=SPECIES[stageId]||'bear';
    const template=await load(newSpecies);
    if(disposed||contextLost||revision!==roundRevision)return false;
    species=newSpecies;
    toyScale=choices.length>=8?.73:choices.length>=6?.78:.87;
    goalText=typeof goal==='string'&&goal.trim()?goal:'JAZZ CLAW';
    updateDisplay(goalText);
    clearEntries();
    try{
      for(const token of choices)entries.set(token.id,instantiate(template,token,stageId));
      batchToyInstances();
    }catch(error){clearEntries();throw error;}
    canvas.dataset.species=species;
    roundReady=true;loadingProgress();return true;
  }

  function batchToyInstances(){
    const groups=new Map();
    for(const e of entries.values())e.group.traverse(o=>{
      if(!o.isMesh||Array.isArray(o.material)||o.material.transparent||o.material.name.startsWith('Jacquard'))return;
      const key=o.geometry.uuid+'|'+o.material.name;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({entry:e,object:o});
    });
    for(const objects of groups.values()){
      if(objects.length<2)continue;
      const first=objects[0].object,material=first.material.clone(),color=!!material.color;
      if(color)material.color.set('#ffffff');
      const mesh=new THREE.InstancedMesh(first.geometry,material,objects.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled=false;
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
      toys.add(mesh);instances.push({mesh,objects,color,morph:!!first.morphTargetInfluences?.length});
    }
  }

  function updateToyInstances(){
    // Update only the current prize transforms, not a second simulation.
    toys.updateMatrixWorld(true);
    for(const {mesh,objects,color,morph} of instances){
      let count=0;
      for(const {entry,object} of objects)if(entry.group.visible){
        mesh.setMatrixAt(count,object.matrixWorld);
        if(color)mesh.setColorAt(count,object.material.color);
        if(morph)mesh.setMorphAt(count,object);
        count++;
      }
      mesh.count=count;
      mesh.instanceMatrix.needsUpdate=true;
      if(color)mesh.instanceColor.needsUpdate=true;
      if(morph)mesh.morphTexture.needsUpdate=true;
    }
  }

  function clutch(ch,scale) {
    const bridge=nodes['Gantry.Bridge'],winch=nodes['Gantry.Winch'],cable=nodes['Lift.BraidedCable'];
    const coil=nodes['Lift.CoiledConduit'],head=nodes['Claw.Head'];
    const x=X(ch.x),z=Z(ch.z);
    bridge.position.z=z;winch.position.x=x;winch.position.z=z;
    cable.position.set(x,SOCKET,z);
    if(coil){coil.position.x=-.444;coil.position.z=z;coil.scale.x=clamp((x+.444-.07)/.17,.16,5);}
    // Simulation has flat tokens 6 units high, but models are plush. At
    // contact height map to the original GLB authored grip and floor pivot.
    const contact=FLOOR+scale*TOY_TO_HEAD;
    const h=contact+(ch.y-WORLD.H)*(REST_HEAD-contact)/(WORLD.Y-WORLD.H);
    const length=Math.max(.05,SOCKET-h);
    head.position.set(x+Math.sin(ch.sway)*length,h,z);
    head.scale.setScalar(scale);
    direction.copy(head.position).sub(cable.position);
    cable.quaternion.setFromUnitVectors(down,direction.clone().normalize());
    cable.scale.y=direction.length()/CABLE_LENGTH;
    head.quaternion.copy(cable.quaternion);
    for(const [name,o] of Object.entries(nodes)){
      if(name.startsWith('Claw.Finger')||name.startsWith('Claw.Elbow')){
        straight.setFromAxisAngle(zAxis,(name.startsWith('Claw.Finger')?.285:.055)*clamp(ch.open,0,1));
        o.quaternion.copy(savedRotations.get(o)).multiply(straight);
      }
    }
    return head;
  }

  function projectPoint(p){
    const a=p.clone().project(camera);
    return {x:(a.x*.5+.5)*width,y:(.5-a.y*.5)*height};
  }

  function placeEntry(entry,item,claw,head) {
    const grabbed=item.state==='held';
    const releasing=item.state==='chute';
    const falling=item.state==='falling';
    let y=FLOOR+Math.max(0,item.y)*.0074;
    const g=entry.group;
    const squeeze=grabbed?.57:0;
    g.scale.setScalar(toyScale);
    g.rotation.set(0,0,0);
    if(grabbed){
      vector.set(0,-TOY_TO_HEAD*toyScale,0).applyQuaternion(head.quaternion).add(head.position);
      g.position.copy(vector);g.quaternion.copy(head.quaternion);
      entry.dropY=g.position.y;
    }else if(releasing){
      // Short, purely visual fall synchronized with the existing release
      // state. The real acquisition callback continues to run in the engine.
      const t=clamp((claw.t-.12)/.18,0,1);
      const start=entry.dropY??(REST_HEAD-TOY_TO_HEAD*toyScale);
      g.position.set(X(claw.x),THREE.MathUtils.lerp(start,FLOOR-.08,t*t),Z(claw.z));
      g.rotation.z=claw.sway*(1-t)-.45*t*t;
    }else {
      // For a slip with the held item still in its fall state, use the same
      // y correction as the grip. This avoids an artificial jump when dropped.
      if(falling&&entry.dropY!=null){
        y=Math.min(entry.dropY,y);
      }
      if(!falling)entry.dropY=null;
      g.position.set(X(item.x),y,Z(item.z));g.rotation.y=clamp(item.tilt||0,-.26,.26)*.22;
    }
    let press=squeeze;
    if(!grabbed&&!releasing&&claw.state==='closing'&&claw.judgement?.item?.uid===item.uid&&claw.judgement.success)
      press=.57*(1-claw.open);
    for(const o of entry.morphs)for(let i=0;i<o.morphTargetInfluences.length;i++)o.morphTargetInfluences[i]=press;
    for(const o of entry.ankles)o.rotation.x=grabbed?claw.sway*2.8:0;
    for(const o of entry.arms)o.rotation.x=grabbed?claw.sway*1.6:0;
    entry.shadow.position.set(g.position.x,FLOOR+.0017,g.position.z);
    const s=.25*toyScale;
    entry.shadow.scale.set(s,s*.8,1);
    entry.shadow.visible=!releasing && g.position.y<FLOOR+.22;
    entry.anchor.copy(g.position).add(V(0,toyScale*.102,toyScale*.088));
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
      entry.tag.position.copy(g.position).add(V(0,toyScale*(far?speciesHeight:0),far?.005:toyScale*.093))
        .addScaledVector(tagUp,metersPerPixel*(far?12:-10));
      entry.tag.scale.set(pxW*metersPerPixel,21*metersPerPixel,1);
    }
    g.visible=item.delay<=0&&item.state!=='gone';
    if(!g.visible){entry.shadow.visible=false;entry.tag.visible=false;}
  }

  function render(world,claw,input={},target=null){
    if(disposed||contextLost||!roundReady||!world||!claw)return false;
    const head=clutch(claw,toyScale);
    const joy=nodes['Joystick.Gimbal'],button=nodes['Button.Plunger'],flap=nodes['Hinge.X'];
    if(joy){joy.rotation.x=clamp(input.dz||0,-1,1)*.24;joy.rotation.z=-clamp(input.dx||0,-1,1)*.24;}
    if(button)button.position.y=.019-(claw.state==='dropping'&&claw.t<.3?.0105*Math.sin(Math.PI*clamp(claw.t/.3,0,1)):0);
    if(flap)flap.rotation.x=claw.state==='releasing'?.60*Math.sin(Math.PI*clamp(claw.t/.3,0,1)):0;
    const canAim=claw.state==='ready'||claw.state==='moving';
    const under=canAim?topItemAt(world,claw.x,claw.z,claw.assist?1.3:1):null;
    aimRing.position.set(X(claw.x),FLOOR+.004,Z(claw.z));aimDot.position.copy(aimRing.position);
    aimRing.visible=aimDot.visible=canAim;
    aimMaterial.color.set(under?'#fff0bd':'#e9b76f');
    for(const e of entries.values()){e.group.visible=e.shadow.visible=e.tag.visible=false;}
    const active=[];
    for(const item of world.items){
      const e=entries.get(item.app.id);
      if(!e)continue;
      placeEntry(e,item,claw,head);active.push([item,e]);
    }
    updateDisplay(target?.label||under?.item?.app?.token?.label||goalText);
    updateToyInstances();
    renderer.render(scene,camera);
    // Interaction always uses the actual visual projection (never the old
    // 2D perspective). Left/right/up/down and list selection stay identical.
    points=[];
    for(const [item,e] of active) {
      if(!e.group.visible||item.state==='held'||item.state==='chute'||item.state==='falling')continue;
      const a=projectPoint(e.anchor),t=e.tag.visible?projectPoint(e.tag.position):null;
      const h=species==='bunny'?.292:species==='bear'?.241:species==='cat'?.25:.259;
      const top=projectPoint(e.group.position.clone().add(V(0,h*toyScale,.005)));
      const base=projectPoint(e.group.position.clone().add(V(0,0,.087*toyScale)));
      const rad=.111*toyScale/metersPerPixel;
      const bbox={l:a.x-rad,r:a.x+rad,t:top.y-5,b:base.y+7};
      if(t){const tw=e.tag.scale.x/(2*metersPerPixel);bbox.l=Math.min(bbox.l,t.x-tw);bbox.r=Math.max(bbox.r,t.x+tw);bbox.b=Math.max(bbox.b,t.y+10);}
      points.push({tokenId:item.app.id,label:item.app.token.label,x:Math.round(t?.x??a.x),y:Math.round(t?.y??a.y),bodyX:a.x,bodyY:a.y,worldX:item.x,worldZ:item.z,bbox,tagX:t?.x,tagY:t?.y,tagWidth:t?e.tag.scale.x/metersPerPixel:0});
    }
    const out=JSON.stringify(points.map(p=>({tokenId:p.tokenId,label:p.label,x:p.x,y:p.y,worldX:p.worldX,worldZ:p.worldZ})));
    if(out!==serialized){serialized=out;canvas.dataset.hits=out;}
    canvas.dataset.triangles=String(renderer.info.render.triangles);
    canvas.dataset.drawCalls=String(renderer.info.render.calls);
    return true;
  }

  function hit(x,y){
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
  return {setRound,resize,render,hit,getAimPoints,dispose};
}
