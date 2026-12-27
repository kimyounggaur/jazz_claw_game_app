import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {createSoftBody,SOFT_BODY_QUALITY,bindSoftVertices,deformSoftVertices} from '../src/music-theory/soft-body.js';

const zero=[0,0,0];
const noGravity={gravity:zero};
const run=(body,seconds,config,dt=1/60)=>{
  for(let i=0;i<Math.ceil(seconds/dt);i++)body.step(dt,config);
};
function centerSpan(b,level,axis=0) {
  const [nx,ny,nz]=b.dimensions;let lo=Infinity,hi=-Infinity;
  for(let z=0;z<nz;z++)for(let x=0;x<nx;x++){
    const n=3*(x+nx*(level+ny*z))+axis;
    lo=Math.min(lo,b.positions[n]);hi=Math.max(hi,b.positions[n]);
  }
  return hi-lo;
}
function meanDelta(b,axis){
  let v=0;for(let i=axis;i<b.positions.length;i+=3)v+=b.positions[i]-b.rest[i];return v/b.stats.particles;
}
function differentDisplacements(b){
  const a=[meanDelta(b,0),meanDelta(b,1),meanDelta(b,2)];let max=0;
  for(let k=0;k<b.positions.length;k+=3)
    max=Math.max(max,Math.hypot(...a.map((x,i)=>b.positions[k+i]-b.rest[k+i]-x)));
  return max;
}

test('soft stuffing cages have positive rest cells, real nonlinear constraints, bounded fixed steps and independent particles',()=>{
  const expected={low:[12,66,12],medium:[36,341,72],high:[80,954,216]};
  for(const quality of Object.keys(SOFT_BODY_QUALITY)){
    const b=createSoftBody({quality}),other=createSoftBody({quality});
    assert.deepEqual([b.stats.particles,b.stats.constraints,b.stats.volumeConstraints],expected[quality]);
    assert.equal(b.positions.length,3*b.stats.particles);
    assert.notEqual(other.positions,b.positions);
    assert.deepEqual(b.positions,b.rest);
    const before=b.stats.steps;
    const state=b.step(120,{gravity:[0,-9.81,0],floorY:b.min[1]});
    assert.ok(state.steps-before<=SOFT_BODY_QUALITY[quality].maxSubsteps);
    assert.ok(state.steps>before);
    assert.ok(b.positions.every(Number.isFinite));
    assert.deepEqual(other.positions,other.rest);
    assert.ok(state.minVolumeRatio>0);
    b.reset();assert.deepEqual(b.positions,b.rest);
  }
});

test('three compliant jaw contacts squeeze the physical lattice, preserve positive stuffing volume and elastically rebound',()=>{
  for(const quality of ['low','medium','high']){
    const b=createSoftBody({quality}),y=Math.floor(b.dimensions[1]/2);
    const base=centerSpan(b,y),end=centerSpan(b,0);
    const config={gravity:zero,jaw:{center:[0,.12,0],gap:.035,radius:.11,strength:1,angle:.13}};
    run(b,1,config);
    const s=b.stats;
    assert.ok(s.contactsJaw>0,quality);
    assert.ok(centerSpan(b,y)<base*.97,[quality,centerSpan(b,y),base]);
    // Not a single global squash: torso and extremities move differently.
    assert.ok(Math.abs(centerSpan(b,y)/base-centerSpan(b,0)/end)>.025,quality);
    assert.ok(s.maxDisplacement>.008&&s.maxStrain>.07,quality);
    assert.ok(s.volumeRatio>.60&&s.volumeRatio<1.05,quality);
    assert.ok(s.minVolumeRatio>0,quality);
    run(b,2,noGravity);
    assert.ok(s.maxDisplacement<.00015,quality);
    assert.ok(Math.abs(s.volumeRatio-1)<.001,quality);
    assert.ok(s.sleeping,quality);
  }
});

test('felt contact and gravity produce visible settled sag; floor and glass planes remain unilateral',()=>{
  for(const quality of ['low','medium','high']){
    const b=createSoftBody({quality}),s=b.stats;
    run(b,3,{floorY:0});
    let minY=Infinity;for(let k=1;k<b.positions.length;k+=3)minY=Math.min(minY,b.positions[k]);
    assert.ok(minY>=-1e-6,[quality,minY]);
    assert.ok(s.contactsFloor>0&&s.maxDisplacement>.001,quality);
    assert.ok(s.sleeping,quality);
  }
  const b=createSoftBody({quality:'medium'}),n=[.18,1,0],offset=.004;
  run(b,.7,{floor:{normal:n,offset},planes:[{normal:[1,0,0],offset:-.065}],gravity:[-5,-9.81,0]});
  for(let k=0;k<b.positions.length;k+=3){
    assert.ok(b.positions[k]*n[0]+b.positions[k+1]>=offset-2e-6);
    assert.ok(b.positions[k]>=-.065-2e-6);
  }
  assert.ok(b.stats.contactsFloor>0&&b.stats.contactsWalls>0);
});

test('inertia and angular loading produce a time-dependent local lag, opposite particle motion and recovery',()=>{
  const b=createSoftBody({quality:'medium'});
  run(b,1/12,{gravity:zero,acceleration:[7,0,0]});
  assert.ok(meanDelta(b,0)<-.009);
  run(b,1.7,noGravity);assert.ok(b.stats.sleeping);
  b.wake();assert.equal(b.stats.sleeping,false);
  run(b,.25,{gravity:zero,angularAcceleration:[0,0,65]});
  assert.ok(differentDisplacements(b)>.009);
  const first=b.positions[0]-b.rest[0],last=b.positions.at(-3)-b.rest.at(-3);
  assert.ok(first<-.004&&last>.004,[first,last]);
  run(b,2,noGravity);assert.ok(b.stats.maxDisplacement<.0001);
});

test('optional neighboring plush collider and extreme jaw retain finite non-inverted cells',()=>{
  const b=createSoftBody({quality:'high'});
  const contact={gravity:zero,contacts:[{center:[.10,.12,0],radii:[.065,.1,.075],strength:.7}]};
  run(b,.5,contact);assert.ok(b.stats.contactsNeighbor>0&&b.stats.maxDisplacement>.003);
  for(let i=0;i<120;i++){
    b.step(1/60,{floorY:0,jaw:{center:[0,.10,0],gap:0,radius:.30,strength:1}});
    assert.ok(b.stats.minVolumeRatio>.02,b.stats.minVolumeRatio);
    assert.ok(b.stats.volumeRatio>.35&&b.stats.volumeRatio<1.6);
    assert.ok(b.stats.maxDisplacement<.15);
  }
  run(b,2,{floorY:0});assert.ok(b.stats.sleeping);
});

test('trilinear GPU-equivalent deformation convention and copy-on-handoff are continuous across qualities',()=>{
  const b=createSoftBody({quality:'medium'});
  run(b,.25,{gravity:zero,jaw:{center:[0,.12,0],gap:.025,radius:.10,strength:1}});
  const samples=new Float32Array([-.04,.11,.03,.031,.21,-.042,0,.12,0]);
  const binding=bindSoftVertices(b,samples),out=new Float32Array(samples.length);
  deformSoftVertices(b,binding,out);
  const direct=new Float32Array(samples.length);
  for(let k=0;k<samples.length;k+=3)b.deformPoint(samples[k],samples[k+1],samples[k+2],direct,k);
  for(let k=0;k<samples.length;k++)assert.ok(Math.abs(out[k]-direct[k])<1e-6);
  assert.ok(out.some((x,i)=>Math.abs(x-samples[i])>.001));
  const held=createSoftBody({quality:'medium'});held.copyStateFrom(b);
  assert.deepEqual(held.positions,b.positions);assert.deepEqual(held.velocities,b.velocities);
  const low=createSoftBody({quality:'low'});low.copyStateFrom(held);
  const reference=new Float32Array(3);
  for(let k=0;k<low.rest.length;k+=3){
    held.deformPoint(low.rest[k],low.rest[k+1],low.rest[k+2],reference);
    for(let i=0;i<3;i++)assert.ok(Math.abs(low.positions[k+i]-reference[i])<1e-6);
  }
});

test('eight concurrent plushes survive deterministic acceleration, squeeze, impact/floor and frame stalls at all quality tiers',t=>{
  for(const quality of ['low','medium','high']){
    const bodies=Array.from({length:8},()=>createSoftBody({quality}));
    const cfg={gravity:[0,-9.81,0],acceleration:[0,0,0],angularAcceleration:[40,0,0],angularVelocity:[5,3,-2],floorY:.004,planes:[{normal:[1,0,0],offset:-.07}],jaw:null,contacts:[{center:[.1,.10,0],radii:[.06,.09,.07],strength:.5}]};
    const jaw={center:[0,.12,0],radius:.12,gap:.022,strength:.9};
    let minCell=1,maxD=0,maxSub=0,minVol=1,maxVol=1;
    const frames=300,start=performance.now();
    for(let n=0;n<frames;n++)for(let i=0;i<8;i++){
      cfg.acceleration[0]=Math.sin(n*.37+i)*18;cfg.acceleration[1]=Math.cos(n*.2)*10;cfg.acceleration[2]=Math.sin(n*.3)*9;
      cfg.angularAcceleration[2]=100*Math.cos(n*.14);jaw.gap=.015+Math.sin(n*.01)*.008;cfg.jaw=n%120<50?jaw:null;
      const s=bodies[i].step(n%17===0?.25:1/60,cfg);
      minCell=Math.min(minCell,s.minVolumeRatio);maxD=Math.max(maxD,s.maxDisplacement);maxSub=Math.max(maxSub,s.substeps);
      minVol=Math.min(minVol,s.volumeRatio);maxVol=Math.max(maxVol,s.volumeRatio);
    }
    const ms=(performance.now()-start)/frames;
    assert.ok(minCell>.015,[quality,minCell]);
    assert.ok(maxD<.15&&minVol>.3&&maxVol<1.8,[quality,minVol,maxVol,maxD]);
    assert.ok(maxSub<=SOFT_BODY_QUALITY[quality].maxSubsteps);
    for(const b of bodies)assert.ok(b.positions.every(Number.isFinite));
    t.diagnostic(`${quality} 8-body solver workload, ${bodies[0].stats.particles} nodes/body, ${bodies[0].stats.constraints} constraints/body, ${ms.toFixed(3)} ms/frame on this executor CPU; min cell ratio ${minCell.toFixed(3)}`);
  }
});
