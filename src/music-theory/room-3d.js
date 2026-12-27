// The room and aim ring are authored GLB meshes, not a textured plane.
// World positions are preserved; only the ring is rebased to the claw floor.
import * as THREE from 'three';
const ASSETS=new URL('../../assets/3d/',import.meta.url);
export function disposeGLTF(root) {
  const geometries=new Set(),materials=new Set(),textures=new Set(),images=new Set();
  root?.traverse(o=>{
    if(o.geometry)geometries.add(o.geometry);
    for(const m of Array.isArray(o.material)?o.material:[o.material])if(m)materials.add(m);
  });
  for(const m of materials) {
    for(const val of Object.values(m))if(val?.isTexture)textures.add(val);
    m.dispose();
  }
  for(const t of textures){if(t.image?.close)images.add(t.image);t.dispose();}
  for(const im of images)im.close();
  for(const g of geometries)g.dispose();
}
export async function createLounge3D({loader,scene,onInvalidate=()=>{}}) {
  const gltf=await loader.loadAsync(new URL('lounge.glb',ASSETS).href);
  const group=gltf.scene;
  group.name='JazzLounge3D';
  const meshes=[];
  group.traverse(o=>{if(o.isMesh)meshes.push(o);});
  group.updateMatrixWorld(true);
  const bounds=new THREE.Box3().setFromObject(group);
  scene.add(group);
  const propNames=[];
  group.traverse(o=>{if(/^R\d\d_/.test(o.name)&&!/Surface$/.test(o.name))propNames.push(o.name);});
  let disposed=false,lastQuality='';
  // Enter the lounge first, then disable its draw calls entirely at close play
  // range. Source coordinates align with A01 exactly.
  function setVisible(visible){if(!disposed&&group.visible!==Boolean(visible)){group.visible=Boolean(visible);onInvalidate();}}
  function setQuality(quality='medium'){
    if(disposed||lastQuality===quality)return;lastQuality=quality;
    const high=quality==='high';
    for(const mesh of meshes){
      mesh.castShadow=high;mesh.receiveShadow=high;
    }
    if(!disposed)onInvalidate();
  }
  function dispose(){
    if(disposed)return;
    disposed=true;group.removeFromParent();disposeGLTF(group);
  }
  setQuality('medium');
  return {group,bounds,propNames,setVisible,setQuality,dispose};
}
export async function loadTargetRing3D(loader) {
  const gltf=await loader.loadAsync(new URL('target-ring.glb',ASSETS).href);
  const group=new THREE.Group();group.name='U01_Target_Ring_Runtime';
  group.add(gltf.scene);
  gltf.scene.updateMatrixWorld(true);
  // Original ring lies in the XZ plane. Keep its design, center, and units.
  const box=new THREE.Box3().setFromObject(gltf.scene);
  const center=box.getCenter(new THREE.Vector3());
  gltf.scene.position.sub(center);
  // The ring is a UI guide on top of a felt floor, not a physical collider.
  const materials=new Set();
  group.traverse(o=>{if(o.isMesh){
    o.castShadow=o.receiveShadow=false;
    for(const m of Array.isArray(o.material)?o.material:[o.material])if(m){materials.add(m);m.depthWrite=false;m.transparent=true;m.opacity=.9;m.side=THREE.DoubleSide;}
  }});
  let disposed=false;
  function setColor(color) {
    for(const m of materials)if(m.color)m.color.set(color);
  }
  function dispose(){if(!disposed){disposed=true;group.removeFromParent();disposeGLTF(group);}}
  return {group,materials,setColor,dispose};
}
