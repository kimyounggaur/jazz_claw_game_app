// Presentation geometry: measured authored plush bounds, damped contacts,
// a flexing coiled conduit, and the release chute path. Never decides a prize.
import * as THREE from 'three';

const clamp=(a,l,h)=>Math.min(h,Math.max(l,a));
const v=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z);
export const QUALITY=Object.freeze({
  low:Object.freeze({dpr:.95,pixels:240000,shadow:false,refraction:false}),
  medium:Object.freeze({dpr:1.3,pixels:420000,shadow:false,refraction:false}),
  high:Object.freeze({dpr:1.65,pixels:850000,shadow:true,refraction:true})
});
export const ease=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};

// Sample the exact rig animations exported from A01. All animation channels
// are evaluated at an engine-owned progress, not a second independent clock.
export function createClipSampler(gltf){
  const clips=new Map();
  for(const clip of gltf.animations||[]){
    const tracks=[];
    for(const track of clip.tracks){
      const i=track.name.lastIndexOf('.');
      const name=track.name.slice(0,i),prop=track.name.slice(i+1);
      const object=gltf.scene.getObjectByName(name)||gltf.scene.getObjectByName(name.replaceAll('.',''));
      if(!object?.[prop])continue;
      tracks.push({object,prop,interpolant:track.createInterpolant()});
    }
    if(tracks.length)clips.set(clip.name,{duration:clip.duration,tracks});
  }
  return {size:clips.size,apply(name,t){
    const clip=clips.get(name);if(!clip)return false;
    for(const {object,prop,interpolant} of clip.tracks){
      const values=interpolant.evaluate(clamp(t,0,1)*clip.duration);
      if(object[prop].fromArray)object[prop].fromArray(values);
      else object[prop]=values[0];
    }
    return true;
  }};
}

export function measurePlush(template){
  template.scene.updateMatrixWorld(true);
  const bounds=new THREE.Box3().setFromObject(template.scene),size=bounds.getSize(v());
  let body=null;
  template.scene.traverse(o=>{if(o.name.startsWith('Core'))body=o;});
  const bb=body?new THREE.Box3().setFromObject(body):bounds;
  const center=bb.getCenter(v()),span=bb.getSize(v());
  // Pad center is 0.289m below the original claw head. Determine the actual
  // grasp height using the authored torso geometry instead of ears / hat.
  return {height:size.y||.24,radius:Math.max(span.x,span.z)*.5||.09,
    gripY:clamp(center.y,.085,.15),halfX:span.x*.5,halfZ:span.z*.5,
    minY:bounds.min.y||0,maxY:bounds.max.y||.24};
}

export function coilPoint(left,right,t){
  const span=Math.max(.02,right-left);
  const sag=clamp(.178 - span*.13,.055,.16);
  const a=Math.PI*t, b=26*Math.PI*t, easeEnd=Math.min(1,t*26,(1-t)*26);
  const dx=span*.5*Math.PI*Math.sin(a),dy=-sag*Math.PI*Math.cos(a);
  const l=Math.hypot(dx,dy)||1;
  const rad=.0117*easeEnd*clamp(1.18-span*.39,.68,1.1);
  return [left+span*(1-Math.cos(a))*.5 + dy/l*rad*Math.cos(b),
    1.459-sag*Math.sin(a)-dx/l*rad*Math.cos(b),rad*Math.sin(b)];
}

// Dynamic spring tube retains the A01 coil's surface material and hand-made
// collars, but its centerline bends continuously; wire gauge stays constant.
export function createFlexibleConduit(node,scene){
  let sourceMaterial=null;
  node?.traverse(o=>{if(o.material?.name==='Mech | Obsidian')sourceMaterial=o.material;});
  const material=sourceMaterial||new THREE.MeshStandardMaterial({color:'#16151a',roughness:.65});
  if(node)node.visible=false;
  const length=156,sides=7, count=(length+1)*sides;
  const positions=new Float32Array(count*3),normals=new Float32Array(count*3),idx=[];
  for(let i=0;i<length;i++)for(let j=0;j<sides;j++){
    const a=i*sides+j,b=i*sides+(j+1)%sides,c=(i+1)*sides+j,d=(i+1)*sides+(j+1)%sides;
    idx.push(a,c,b,b,c,d);
  }
  const geometry=new THREE.BufferGeometry(),pos=new THREE.BufferAttribute(positions,3).setUsage(THREE.DynamicDrawUsage);
  const normal=new THREE.BufferAttribute(normals,3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position',pos);geometry.setAttribute('normal',normal);geometry.setIndex(idx);
  const mesh=new THREE.Mesh(geometry,material);mesh.frustumCulled=false;scene.add(mesh);
  const capMat=new THREE.MeshStandardMaterial({color:'#5b5150',roughness:.28,metalness:.85});
  const capGeo=new THREE.CylinderGeometry(.017,.021,.009,12);
  const caps=[new THREE.Mesh(capGeo,capMat),new THREE.Mesh(capGeo,capMat)];
  for(const cap of caps)scene.add(cap);
  const a=v(),b=v(),tangent=v(),side=v(),up=v();
  let lastX=Infinity,lastZ=Infinity;
  return {update(x,z){
    if(Math.abs(x-lastX)<.0007&&Math.abs(z-lastZ)<.0007)return;
    lastX=x;lastZ=z;const right=Math.max(-.419,x),left=-.444;
    for(let i=0;i<=length;i++){
      const t=i/length,[px,py,pz]=coilPoint(left,right,t);
      a.fromArray(coilPoint(left,right,Math.max(0,t-.001)));
      b.fromArray(coilPoint(left,right,Math.min(1,t+.001)));
      tangent.subVectors(b,a).normalize();side.set(0,0,1).cross(tangent).normalize();
      if(side.lengthSq()<.001)side.set(1,0,0);
      up.crossVectors(tangent,side).normalize();
      for(let j=0;j<sides;j++){
        const q=2*Math.PI*j/sides,c=Math.cos(q),s=Math.sin(q);
        const nx=side.x*c+up.x*s,ny=side.y*c+up.y*s,nz=side.z*c+up.z*s,k=3*(i*sides+j);
        normals[k]=nx;normals[k+1]=ny;normals[k+2]=nz;
        positions[k]=px+.0059*nx;positions[k+1]=py+.0059*ny;positions[k+2]=z+pz+.0059*nz;
      }
    }
    pos.needsUpdate=normal.needsUpdate=true;
    caps[0].position.set(left,1.462,z);caps[1].position.set(right,1.462,z);
  },setVisible(show){mesh.visible=show;for(const c of caps)c.visible=show;},dispose(){
    scene.remove(mesh,...caps);geometry.dispose();capGeo.dispose();capMat.dispose();
    if(!sourceMaterial)material.dispose();
  }};
}

// Analytic damped squash/elastic recovery. Kinematic state comes from the
// learning engine; the model boundaries supply the safe visual constraints.
export function plushContact(dx,dz,radius,offset,open){
  const distance=Math.hypot(dx,dz);
  const overlap=clamp(1-distance/Math.max(.001,radius),0,1);
  return clamp((1-open)*(.22+.38*overlap)*(1-.19*clamp(offset||0,0,1)),0,.6);
}
export function damped(current,target,dt,speed=15){
  return target+(current-target)*Math.exp(-speed*clamp(dt,0,.1));
}

// The actual C09 slide goes from the left chute (-.35,.64,.19) to the
// felt-covered receiver bed (y≈.16,z≈.56). Last 20% presents the plush
// outside the hinged C11 opening; a separate DOM slot transition follows.
export function prizePath(start,t,scale){
  const p=clamp(t,0,1), mix=(a,b,f)=>a+(b-a)*f;
  const pts=[start,[-.35,.53,.18],[-.32,.24,.27],[-.29,.16,.51],[-.29,.18,.66],[-.29,.31,.76]];
  const times=[0,.2,.44,.68,.84,1];
  let i=0;while(i<times.length-2&&p>times[i+1])i++;
  let f=clamp((p-times[i])/(times[i+1]-times[i]),0,1);
  if(i===0)f=f*f;
  else f=ease(f);
  let y=mix(pts[i][1],pts[i+1][1],f);
  if(i===3)y+=.04*Math.sin(Math.PI*f);
  return {x:mix(pts[i][0],pts[i+1][0],f),y,z:mix(pts[i][2],pts[i+1][2],f),
    tilt:i<2?mix(-.13,-.91,p/.44):mix(-.9,0,ease((p-.44)/.56)),
    scale:scale*(1-.08*Math.sin(Math.PI*p))};
}
