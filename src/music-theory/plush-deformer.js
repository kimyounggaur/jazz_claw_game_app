// Feed independently simulated cage particles to the authored, quantized GLB
// vertices. Batching stays instanced: each instance supplies its own texture row.
// The trilinear field deforms the whole doll (including stitches, ears, hat and
// badge) in the same coordinates, so attachments cannot detach under squeeze.
import * as THREE from 'three';

const MAX_NODES=80, ROWS=18;
const DEFORM_GLSL=`
uniform sampler2D plushCage;
uniform vec3 plushMin;
uniform vec3 plushSize;
uniform ivec3 plushDims;
uniform mat4 plushToRoot;
uniform mat4 plushFromRoot;
uniform float plushSlot;
#ifdef USE_INSTANCING
attribute float plushInstanceSlot;
#endif
vec3 plushSample(ivec3 n, int row) {
  int col=n.x+plushDims.x*(n.y+plushDims.y*n.z);
  return texelFetch(plushCage,ivec2(col,row),0).xyz;
}
void plushField(vec3 meshPoint, out vec3 delta, out mat3 jac) {
  #ifdef USE_INSTANCING
    int row=int(plushInstanceSlot+.5);
  #else
    int row=int(plushSlot+.5);
  #endif
  delta=vec3(0.0);jac=mat3(1.0);
  if (texelFetch(plushCage,ivec2(0,row),0).w<.5) return;
  vec3 root=(plushToRoot*vec4(meshPoint,1.0)).xyz;
  vec3 cellCount=vec3(plushDims-ivec3(1));
  vec3 t=clamp((root-plushMin)/plushSize,0.0,1.0)*cellCount;
  ivec3 i=min(ivec3(floor(t)),plushDims-ivec3(2));
  vec3 f=t-vec3(i);
  vec3 a=plushSample(i,row),b=plushSample(i+ivec3(1,0,0),row);
  vec3 c=plushSample(i+ivec3(0,1,0),row),d=plushSample(i+ivec3(1,1,0),row);
  vec3 e=plushSample(i+ivec3(0,0,1),row),g=plushSample(i+ivec3(1,0,1),row);
  vec3 h=plushSample(i+ivec3(0,1,1),row),j=plushSample(i+ivec3(1,1,1),row);
  delta=mix(mix(mix(a,b,f.x),mix(c,d,f.x),f.y),
            mix(mix(e,g,f.x),mix(h,j,f.x),f.y),f.z);
  // Analytic derivative of the same interpolation, not a second set of
  // particle samples. Change-of-basis plus cofactor transform keeps deformed
  // surface normals (including quantized mesh transforms) lit correctly.
  vec3 s=cellCount/plushSize;
  vec3 dx=mix(mix(b-a,d-c,f.y),mix(g-e,j-h,f.y),f.z)*s.x;
  vec3 dy=mix(mix(c-a,d-b,f.x),mix(h-e,j-g,f.x),f.z)*s.y;
  vec3 dz=mix(mix(e-a,g-b,f.x),mix(h-c,j-d,f.x),f.y)*s.z;
  mat3 F=mat3(vec3(1.0,0.0,0.0)+dx,vec3(0.0,1.0,0.0)+dy,vec3(0.0,0.0,1.0)+dz);
  jac=mat3(cross(F[1],F[2]),cross(F[2],F[0]),cross(F[0],F[1]));
}
`;

export function createPlushDeformer(){
  const data=new Float32Array(MAX_NODES*ROWS*4);
  const texture=new THREE.DataTexture(data,MAX_NODES,ROWS,THREE.RGBAFormat,THREE.FloatType);
  texture.magFilter=texture.minFilter=THREE.NearestFilter;texture.generateMipmaps=false;texture.needsUpdate=true;
  const uniforms={
    plushCage:{value:texture},plushMin:{value:new THREE.Vector3()},plushSize:{value:new THREE.Vector3(1,1,1)},
    plushDims:{value:new THREE.Vector3(2,3,2)}
  };
  let dirty=false;
  function configure(body){
    uniforms.plushMin.value.fromArray(body.min);
    uniforms.plushSize.value.fromArray(body.max).sub(uniforms.plushMin.value).max(new THREE.Vector3(.001,.001,.001));
    uniforms.plushDims.value.fromArray(body.dimensions);
    data.fill(0);dirty=true;
  }
  function update(slot,body){
    if(slot<0||slot>=ROWS||!body)return;
    const row=slot*MAX_NODES*4;let active=false;
    for(let i=0,k=0;i<body.positions.length;i+=3,k+=4){
      const dx=Math.fround(body.positions[i]-body.rest[i]),dy=Math.fround(body.positions[i+1]-body.rest[i+1]),dz=Math.fround(body.positions[i+2]-body.rest[i+2]);
      active ||= Math.abs(dx)+Math.abs(dy)+Math.abs(dz)>1e-7;
      const index=row+k;
      if(data[index]!==dx||data[index+1]!==dy||data[index+2]!==dz){
        data[index]=dx;data[index+1]=dy;data[index+2]=dz;dirty=true;
      }
    }
    const state=active?1:0;
    if(data[row+3]!==state){data[row+3]=state;dirty=true;}
  }
  function clear(slot){if(slot<0||slot>=ROWS)return;data.fill(0,slot*MAX_NODES*4,(slot+1)*MAX_NODES*4);dirty=true;}
  function flush(){if(dirty){texture.needsUpdate=true;dirty=false;}}
  function bindMaterial(material,toRoot,slot){
    const localUniforms={...uniforms,
      plushToRoot:{value:toRoot},plushFromRoot:{value:toRoot.clone().invert()},plushSlot:{value:slot}};
    material.onBeforeCompile=(shader)=>{
      Object.assign(shader.uniforms,localUniforms);
      shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\n'+DEFORM_GLSL);
      // The depth and color programs use identical particle positions, so
      // high-quality shadow maps do not lag behind the flexible surface.
      // Depth material wraps its normal include in a conditional. Its cage
      // coordinate declaration must live unconditionally in begin_vertex.
      if(!material.isMeshDepthMaterial&&shader.vertexShader.includes('#include <beginnormal_vertex>')){
        shader.vertexShader=shader.vertexShader.replace('#include <beginnormal_vertex>',`
#include <beginnormal_vertex>
vec3 plushDelta;mat3 plushJac;
plushField(position,plushDelta,plushJac);
vec3 rootNormal=transpose(mat3(plushFromRoot))*objectNormal;
objectNormal=transpose(mat3(plushToRoot))*plushJac*rootNormal;
`);
        shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\ntransformed+=mat3(plushFromRoot)*plushDelta;');
      }else{
        shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',`
#include <begin_vertex>
vec3 plushDelta;mat3 plushJac;
plushField(position,plushDelta,plushJac);
transformed+=mat3(plushFromRoot)*plushDelta;
`);
      }
    };
    material.customProgramCacheKey=()=> 'plush-cage-v1';
    material.needsUpdate=true;
  }
  // Mesh-to-root rest matrices include GLTF's normalized/quantized decode
  // transforms. All instanced objects of the same original node share these.
  function bindMesh(mesh,object,root,slot,{instanced=false}={}){
    const toRoot=root.matrixWorld.clone().invert().multiply(object.matrixWorld);
    const ownMaterials=[];
    const bind=source=>{const m=source.clone();bindMaterial(m,toRoot,slot);ownMaterials.push(m);return m;};
    mesh.material=Array.isArray(mesh.material)?mesh.material.map(bind):bind(mesh.material);
    const depth=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
    depth.side=Array.isArray(mesh.material)?mesh.material[0].side:mesh.material.side;
    bindMaterial(depth,toRoot,slot);mesh.customDepthMaterial=depth;ownMaterials.push(depth);
    let slots=null,geometry=null;
    if(instanced){
      geometry=mesh.geometry.clone();
      slots=new THREE.InstancedBufferAttribute(new Float32Array(mesh.count),1).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('plushInstanceSlot',slots);
      mesh.geometry=geometry;
    }
    mesh.frustumCulled=false;
    return {slots,dispose(){for(const m of ownMaterials)m.dispose();geometry?.dispose();}};
  }
  return {configure,update,clear,flush,bindMesh,dispose:()=>texture.dispose(),maxNodes:MAX_NODES};
}
