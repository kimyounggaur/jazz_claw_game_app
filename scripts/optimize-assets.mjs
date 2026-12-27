// Offline mobile glTF derivatives from the authored Jazz Claw masters.
// Usage: node scripts/optimize-assets.mjs <master GLB directory> <meshoptimizer directory>
// Needs Node.js and Python Pillow for resizing embedded textures.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [source,lib,version]=process.argv.slice(2);
if (!source || !lib) throw Error('Specify GLB and meshoptimizer directories');
const {MeshoptEncoder:E}=await import(pathToFileURL(path.resolve(lib,'meshopt_encoder.module.js')));
const {MeshoptSimplifier:S}=await import(pathToFileURL(path.resolve(lib,'meshopt_simplifier.module.js')));
const {MeshoptDecoder:D}=await import(pathToFileURL(path.resolve(lib,'meshopt_decoder.module.js')));
await Promise.all([E.ready,S.ready,D.ready]);
const out=path.resolve(path.dirname(new URL(import.meta.url).pathname),'../assets/3d');
fs.mkdirSync(out,{recursive:true});
function load(name){
 const data=fs.readFileSync(path.join(source,name+'.glb'));
 const len=data.readUInt32LE(12);
 return [JSON.parse(data.subarray(20,20+len)),data.subarray(28+len)];
}
function glb(doc,buf){
 let json=Buffer.from(JSON.stringify(doc));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);
 let h=Buffer.alloc(20),bh=Buffer.alloc(8);
 h.write('glTF',0);h.writeUInt32LE(2,4);h.writeUInt32LE(28+json.length+buf.length,8);
 h.writeUInt32LE(json.length,12);h.write('JSON',16);bh.writeUInt32LE(buf.length,0);bh.write('BIN\0',4);
 return Buffer.concat([h,json,bh,buf]);
}
const blank=load('T39_Bear_Blank');const blankim=blank[0].images.find(v=>v.name==='Blank');
function imageData(d,bin,im){const v=d.bufferViews[im.bufferView];return bin.subarray(v.byteOffset||0,(v.byteOffset||0)+v.byteLength)}
const blankimage=imageData(...blank,blankim);
function jpeg(im,name,dim){
 const script=`import io,sys
from PIL import Image,ImageFilter
im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB')
im.thumbnail((int(sys.argv[1]),int(sys.argv[1])), Image.Resampling.LANCZOS)
out=io.BytesIO()
try: im.save(out,'JPEG',quality=int(sys.argv[2]),optimize=True,subsampling=0)
except OSError:
 out=io.BytesIO(); im.save(out,'JPEG',quality=int(sys.argv[2]),optimize=False,subsampling=0)
sys.stdout.buffer.write(out.getvalue())`;
 const normal=name==='pileNormal';
 const r=spawnSync('python',['-c',script,''+dim,normal?'91':'84'],{input:im,maxBuffer:8e6});
 if(r.status!==0)throw new Error(r.stderr.toString());return r.stdout;
}
const maps={SCALAR:1,VEC2:2,VEC3:3,VEC4:4},encoderBytes={5123:2,5125:4,5126:4};
function getAcc(d,bin,i){
 const a=d.accessors[i],b=d.bufferViews[a.bufferView],stride=maps[a.type],offset=(b.byteOffset||0)+(a.byteOffset||0);
 const typ=encoderBytes[a.componentType];const ctor={5123:Uint16Array,5125:Uint32Array,5126:Float32Array}[a.componentType];
 if(!b.byteStride) return new ctor(bin.buffer,bin.byteOffset+offset,a.count*stride).slice();
 const dst=new ctor(a.count*stride),v=new DataView(bin.buffer,bin.byteOffset+offset,b.byteLength-(a.byteOffset||0)),fn={5123:'getUint16',5125:'getUint32',5126:'getFloat32'}[a.componentType];
 for(let j=0;j<a.count;j++)for(let k=0;k<stride;k++)dst[j*stride+k]=v[fn](j*b.byteStride+k*typ,true);
 return dst;
}
function canonical(x){if(x===null||typeof x!=='object')return JSON.stringify(x);if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}'}
// Retain only authored lounge nodes with their declared transforms and hierarchy.
// Avoid duplicated cabinet/toy geometry: A03 is reconstructed from live machine + lounge.
function extractLounge(src){
 const root=src.scenes[src.scene??0].nodes[0];
 src.nodes[root].children=src.nodes[root].children.filter(i=>/^R\d{2}_/.test(src.nodes[i].name));
 const usedNodes=new Set(),usedMeshes=new Set(),usedMaterials=new Set(),usedTextures=new Set(),usedImages=new Set();
 const visit=i=>{if(usedNodes.has(i))return;usedNodes.add(i);const n=src.nodes[i];if(n.mesh!=null)usedMeshes.add(n.mesh);(n.children??[]).forEach(visit);};
 visit(root);
 for(const i of usedMeshes)for(const p of src.meshes[i].primitives)usedMaterials.add(p.material);
 const visitTextures=(o,cb)=>{for(const [k,v] of Object.entries(o))if(v&&typeof v==='object'){if(k.endsWith('Texture')&&'index'in v)cb(v);else visitTextures(v,cb);}};
 for(const i of usedMaterials)visitTextures(src.materials[i],v=>usedTextures.add(v.index));
 for(const i of usedTextures)usedImages.add(src.textures[i].source);
 const compact=(field,used)=>{const map=new Map();src[field]=src[field].filter((_,i)=>{if(!used.has(i))return false;map.set(i,map.size);return true;});return map;};
 const ni=compact('nodes',usedNodes),mi=compact('meshes',usedMeshes),mai=compact('materials',usedMaterials),ti=compact('textures',usedTextures),ii=compact('images',usedImages);
 for(const n of src.nodes){if(n.mesh!=null)n.mesh=mi.get(n.mesh);if(n.children)n.children=n.children.map(i=>ni.get(i));}
 for(const mesh of src.meshes)for(const p of mesh.primitives)p.material=mai.get(p.material);
 for(const m of src.materials)visitTextures(m,v=>{v.index=ti.get(v.index)});
 for(const t of src.textures)t.source=ii.get(t.source);
 src.scenes=[{nodes:[ni.get(root)],name:'Jazz Lounge — original room furnishings R01–R10'}];src.scene=0;
}
function optimize(name,dest,toy,profile='default'){
 const [src,bin]=load(name);
 if(profile==='room')extractLounge(src);
 const d={...src,asset:{version:'2.0',generator:'Jazz Claw • Mobile derivatives / meshoptimizer'},accessors:[],bufferViews:[]};
 const parts=[];let offset=0,virtual=0;
 function push(buf){
  buf=Buffer.from(buf);let pos=offset;parts.push(buf);offset+=buf.length;
  if(offset%4){const pad=Buffer.alloc(4-offset%4);parts.push(pad);offset+=pad.length;}return pos;
 }
 function accessor(typed,type,semantic,original){
  const count=typed.length/maps[type],comp=typed instanceof Float32Array?5126:typed instanceof Uint32Array?5125:5123;
  let view;let stride=maps[type]*typed.BYTES_PER_ELEMENT;
  // Pack high precision octahedral unit normals; retain floating-point morph deltas.
  if(!toy&&semantic==='NORMAL'){
   stride=4;const v=new Float32Array(count*4);
   for(let i=0;i<count;i++)v.set(typed.subarray(i*3,i*3+3),i*4);
   const pre=E.encodeFilterOct(v,count,stride,8),packed=E.encodeGltfBuffer(pre,count,stride,'ATTRIBUTES'),decoded=new Uint8Array(count*stride);
   D.decodeGltfBuffer(decoded,count,stride,packed,'ATTRIBUTES','OCTAHEDRAL');
   view={buffer:1,byteOffset:virtual,byteLength:decoded.byteLength,byteStride:stride,extensions:{EXT_meshopt_compression:{buffer:0,byteOffset:push(packed),byteLength:packed.byteLength,byteStride:stride,count,mode:'ATTRIBUTES',filter:'OCTAHEDRAL'}}};
   virtual+=decoded.byteLength;const i=d.bufferViews.push(view)-1;
   return d.accessors.push({bufferView:i,componentType:5120,normalized:true,count,type:'VEC3'})-1;
  }
  const bytes=new Uint8Array(typed.buffer,typed.byteOffset,typed.byteLength);
  if(semantic==='ANIM'){
   view={buffer:0,byteOffset:push(bytes),byteLength:bytes.byteLength};
  }else{
   const mode=semantic==='INDEX'?'TRIANGLES':'ATTRIBUTES';
   let filter='NONE', pre=bytes;
   if(mode==='ATTRIBUTES'&&typed instanceof Float32Array){
    filter='EXPONENTIAL';
    // 17 significant bits for positions / morph positions; 13 for normals and UV.
    pre=E.encodeFilterExp(typed,count,stride,semantic==='POSITION'?(toy?18:16):semantic==='NORMAL'?14:16,'SharedVector');
   }
   const packed=E.encodeGltfBuffer(pre,count,stride,mode);
   const decoded=new Uint8Array(bytes.byteLength);
   // Verify every encoded stream decodes and preserves indices.
   D.decodeGltfBuffer(decoded,count,stride,packed,mode,filter);
   if(semantic==='INDEX'){
    const idx=new (typed.constructor)(decoded.buffer);
    // Triangle encoder may rotate triangle indices cyclically, preserving winding.
    for(let i=0;i<idx.length;i+=3){if(!((idx[i]===typed[i]&&idx[i+1]===typed[i+1]&&idx[i+2]===typed[i+2])||(idx[i]===typed[i+1]&&idx[i+1]===typed[i+2]&&idx[i+2]===typed[i])||(idx[i]===typed[i+2]&&idx[i+1]===typed[i]&&idx[i+2]===typed[i+1])))throw Error('Invalid meshopt triangles')}
   }
   view={buffer:1,byteOffset:virtual,byteLength:bytes.byteLength,
     extensions:{EXT_meshopt_compression:{buffer:0,byteOffset:push(packed),byteLength:packed.byteLength,byteStride:stride,count,mode,filter}}};
   if(mode==='ATTRIBUTES')view.byteStride=stride;
   virtual+=bytes.byteLength;virtual=(virtual+3)&~3;
   if(typed instanceof Float32Array)typed=new Float32Array(decoded.buffer); // bounds refer to decoded stream
  }
  const i=d.bufferViews.push(view)-1,a={bufferView:i,componentType:comp,count,type};
  if((semantic==='POSITION')||semantic==='INDEX'||original?.min){
   const n=maps[type],min=Array(n).fill(Infinity),max=Array(n).fill(-Infinity);
   for(let k=0;k<typed.length;k++){const j=k%n;min[j]=Math.min(min[j],typed[k]);max[j]=Math.max(max[j],typed[k]);}
   a.min=min;a.max=max;
  }
  return d.accessors.push(a)-1;
 }
 // Resize and replace authored textures with compact JPEGs. Keep original UVs.
 const ir=[];const imkeys=new Map();d.images=[];
 for(const im of src.images||[]){
  const n=im.name, isLabel=toy&&!['pileNormal','pileCloud'].includes(n);
  let img=isLabel?blankimage:imageData(src,bin,im);
  let key=isLabel?'Blank':n;
  const hash=profile==='default'?key:key+':'+createHash('sha1').update(img).digest('hex');
  if(imkeys.has(hash)){ir.push(imkeys.get(hash));continue;}
  const dim=toy?(n==='pileNormal'?128:n==='pileCloud'?128:256): (n==='mural'?512:n==='walnut'?512:profile==='room'?256:profile==='demo'&&['pileCloud','pileNormal'].includes(n)?128:256);
  img=jpeg(img,key,dim);
  const bvi=d.bufferViews.push({buffer:0,byteOffset:push(img),byteLength:img.length})-1;
  const nd=d.images.push({name:key,bufferView:bvi,mimeType:'image/jpeg'})-1;
  imkeys.set(hash,nd);ir.push(nd);
 }
 if(!d.images.length)delete d.images;
 const tx=[];const txmap=new Map();d.textures=[];
 for(const t of src.textures||[]){
  const nt={...t,source:ir[t.source]};const key=canonical(nt);
  if(!txmap.has(key)) txmap.set(key,d.textures.push(nt)-1);
  tx.push(txmap.get(key));
 }
 if(!d.textures.length)delete d.textures;
 const matkeys=new Map(),matremap=[];d.materials=[];
 for(const sm of src.materials){
  const m=structuredClone(sm);
  const ren=o=>{for(const [k,v] of Object.entries(o)){if(v&&typeof v==='object'){if(k.endsWith('Texture')&&'index'in v)v.index=tx[v.index];else ren(v)}}};ren(m);
  if(toy){
   if(m.name.startsWith('Jacquard | ')){m.name='Jacquard | Blank';}
  }else{
   // Surface lightness, clear coat and texture remain exactly as the model.
  }
  const k=canonical(m);
  if(!matkeys.has(k))matkeys.set(k,d.materials.push(m)-1);
  matremap.push(matkeys.get(k));
 }
 let triBefore=0,triAfter=0,totalVerts=0;
 function process(p,meshName){
  const material=matremap[p.material], mat=d.materials[material];
  const soft=toy||(profile==='demo'&&(/^(Ankle|Bib|Core|Ear|Face|Shoulder|Tail|Ribbon|Beret|Fedora)/.test(meshName)||p.targets?.length))||profile==='accessory';
  const attributes=Object.fromEntries(Object.entries(p.attributes).filter(([k])=>k!=='TEXCOORD_1'&&(k!=='TEXCOORD_0'||JSON.stringify(mat).includes('Texture'))));
  // Read original vertex attributes, including morph-target deltas.
  const attribs=Object.entries(attributes).map(([k,i])=>({k,n:maps[src.accessors[i].type],a:getAcc(src,bin,i),type:src.accessors[i].type}));
  for(let ti=0;ti<(p.targets||[]).length;ti++) for(const [k,i]of Object.entries(p.targets[ti]))attribs.push({k:'m'+ti+':'+k,n:maps[src.accessors[i].type],a:getAcc(src,bin,i),type:src.accessors[i].type});
  const indices=new Uint32Array(getAcc(src,bin,p.indices));
  triBefore+=indices.length/3;
  // Weld identical/shallow float discrepancies at attribute seams to give the simplifier meaningful topology.
  const oldN=attribs[0].a.length/attribs[0].n,used=new Map(),reverse=[],map=new Uint32Array(oldN);
  // Collapse positional seams on the cabinet, then restore the original hard-edge normals.
  const protectedDetail=!soft&&(meshName==='Backdrop'||/City screenprint|Backlit logotype|Amber LED|Filament/.test(mat.name));
  const mergeNormals=!soft&&!protectedDetail, normal=attribs.find(a=>a.k==='NORMAL').a, nOptions=[];
  const q=(name,value)=>Math.round(value*(name.includes('POSITION')?500000:name.includes('NORMAL')?2000:20000));
  for(let i=0;i<oldN;i++){
   const key=attribs.filter(a=>!mergeNormals||a.k!=='NORMAL').map(({k,n,a})=>Array.from(a.subarray(i*n,i*n+n),x=>q(k,x)).join(',')).join(';');
   if(!used.has(key)){used.set(key,reverse.length);reverse.push(i);}
   map[i]=used.get(key);
   if(mergeNormals){const ns=normal.subarray(i*3,i*3+3),arr=nOptions[map[i]]??=[];if(!arr.some(v=>v.every((x,k)=>Math.abs(x-ns[k])<.001)))arr.push(Array.from(ns));}
  }
  for(const a of attribs){
   const arr=new Float32Array(reverse.length*a.n);
   reverse.forEach((i,j)=>arr.set(a.a.subarray(i*a.n,i*a.n+a.n),j*a.n));
   a.a=arr;
  }
  let welded=new Uint32Array(indices.map(i=>map[i]).reduce((acc,i)=>{acc.push(i);return acc},[]));
  const valid=[];
  for(let i=0;i<welded.length;i+=3){const a=welded[i],b=welded[i+1],c=welded[i+2];if(a!==b&&b!==c&&c!==a)valid.push(a,b,c);}
  welded=new Uint32Array(valid);
  // Silhouette-aware target: bound absolute simplification error in meter units.
  // Small claws, letterforms and ornament details have tighter limits.
  const position=attribs.find(a=>a.k==='POSITION').a;
  const scale=S.getScale(position,3);
  const cap=soft?.00046:profile==='room'?.0038:profile==='tool'?.0010:meshName.startsWith('Display.LED')?.00045:meshName.startsWith('Claw.')?.00065:meshName.startsWith('Gantry.')?.0015:meshName==='Lower skirt'?.0020:.0016;
  const err=Math.min(cap,scale*(soft?.012:profile==='room'?.05:.025));
  const ratio=soft?.37:profile==='room'?.10:profile==='tool'?.23:.16;
  let reduced=welded;
  if(!protectedDetail&&welded.length>72){
   [reduced]=S.simplify(welded,position,3,Math.max(24,Math.floor(welded.length*ratio/3)*3),err,['ErrorAbsolute']);
  }
  if(!reduced.length)reduced=welded;
  if(mergeNormals){
   const split=new Map(),verts=[],norms=[],res=new Uint32Array(reduced.length);
   for(let i=0;i<reduced.length;i+=3){
    const A=reduced[i]*3,B=reduced[i+1]*3,C=reduced[i+2]*3;
    const ux=position[B]-position[A],uy=position[B+1]-position[A+1],uz=position[B+2]-position[A+2],vx=position[C]-position[A],vy=position[C+1]-position[A+1],vz=position[C+2]-position[A+2];
    const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;
    for(let k=0;k<3;k++){
     const v=reduced[i+k],opts=nOptions[v];let bi=0,best=-Infinity;
     for(let j=0;j<opts.length;j++){const n=opts[j],dot=n[0]*x+n[1]*y+n[2]*z;if(dot>best){best=dot;bi=j;}}
     const key=v+'|'+bi;
     if(!split.has(key)){split.set(key,verts.length);verts.push(v);norms.push(...opts[bi]);}
     res[i+k]=split.get(key);
    }
   }
   for(const a of attribs){
    if(a.k==='NORMAL'){a.a=Float32Array.from(norms);continue;}
    const arr=new Float32Array(verts.length*a.n);
    verts.forEach((v,i)=>arr.set(a.a.subarray(v*a.n,v*a.n+a.n),i*a.n));a.a=arr;
   }
   reverse.length=verts.length;reduced=res;
  }
  const [remap,count]=E.reorderMesh(reduced,true,true);
  const final=p.targets?.length?{attributes:{},targets:p.targets.map(()=>({})),material}:{attributes:{},material};
  for(const a of attribs){
   let dst=new Float32Array(count*a.n);
   for(let i=0;i<reverse.length;i++){const j=remap[i];if(j!==undefined&&j!==0xffffffff)dst.set(a.a.subarray(i*a.n,i*a.n+a.n),j*a.n);}
   const [prefix,sem]=a.k.startsWith('m')?a.k.split(':'):[null,a.k];
   const ai=accessor(dst,a.type,sem);
   if(prefix)final.targets[Number(prefix.slice(1))][sem]=ai;else final.attributes[sem]=ai;
  }
  final.indices=accessor(count<=65535?Uint16Array.from(reduced):reduced,'SCALAR','INDEX');
  triAfter+=reduced.length/3;totalVerts+=count;
  return final;
 }
 d.meshes=src.meshes.map(m=>({...m, name:toy&&m.name.startsWith('Bib |')?'Bib':m.name,primitives:m.primitives.map(p=>process(p,m.name))}));
 if(toy&&profile==='default')for(const node of d.nodes){if(node.name.startsWith('Bib |')){node.name='Bib';if(node.extras)node.extras.label='Blank';}if(node.extras?.species){node.name=dest;node.extras.label='Blank';}}
 if(src.animations){
  const mapped=new Map(),conv=i=>{if(!mapped.has(i)){const a=src.accessors[i];mapped.set(i,accessor(getAcc(src,bin,i),a.type,'ANIM',a));}return mapped.get(i);};
  d.animations=src.animations.map(a=>({...a,samplers:a.samplers.map(s=>({...s,input:conv(s.input),output:conv(s.output)}))}));
 }
 d.extensionsUsed=[...new Set([...(src.extensionsUsed||[]),'EXT_meshopt_compression',...(!toy?['KHR_mesh_quantization']:[])])];
 d.extensionsRequired=[...new Set([...(src.extensionsRequired||[]),'EXT_meshopt_compression',...(!toy?['KHR_mesh_quantization']:[])])];
 d.buffers=[{byteLength:offset},{byteLength:virtual,extensions:{EXT_meshopt_compression:{fallback:true}}}];
 const result=glb(d,Buffer.concat(parts));
 fs.writeFileSync(path.join(out,dest+'.glb'),result);
 const stats={file:dest+'.glb',bytes:result.length,triangles:triAfter,sourceTriangles:triBefore,vertices:totalVerts,...(profile!=='default'?{master:name+'.glb',profile,nodes:d.nodes.length,animations:(d.animations??[]).map(a=>a.name)}:{})};
 console.log(stats);return stats;
}
// Extra assets in the full remaster. Use a separate profile and manifest;
// invoking without --v3 reproduces the existing five mobile base models.
if(version==='--v3'){
 const targets=[
 ['A03_Jazz_Lounge','lounge',false,'room'],
 ['U01_Target_Ring','target-ring',false,'tool'],
 ['U02_Studio_Keys_F3_A5','studio-keys',false,'tool'],
 ['U03_Chord_Rack','chord-rack',false,'tool'],
 ['U04_Tension_Rack','tension-rack',false,'tool'],
 ['U05_Voice_Rack','voice-rack',false,'tool'],
 ['U06_Cadence_Rack','cadence-rack',false,'tool'],
 ['A02_First_Chord','first-chord',false,'demo'],
 ['A04_Players','players',false,'demo'],
 ['T39_Bear_Blank','blank-bear',true,'blank'],
 ['T40_Bunny_Blank','blank-bunny',true,'blank'],
 ['T41_Cat_Blank','blank-cat',true,'blank'],
 ['T42_Penguin_Blank','blank-penguin',true,'blank'],
 ['T43_Bow','accessory-bow',false,'accessory'],
 ['T44_Beret','accessory-beret',false,'accessory'],
 ['T45_Fedora','accessory-fedora',false,'accessory'],
 ];
 const wanted=process.argv.slice(5);
 const stats=targets.filter(t=>!wanted.length||wanted.includes(t[1])).map(args=>optimize(...args));
 let prior=[];
 if(wanted.length&&fs.existsSync(path.join(out,'stats-v3.json')))prior=JSON.parse(fs.readFileSync(path.join(out,'stats-v3.json'),'utf8'));
 const map=new Map(prior.map(s=>[s.file,s]));stats.forEach(s=>map.set(s.file,s));
 fs.writeFileSync(path.join(out,'stats-v3.json'),JSON.stringify([...map.values()],null,2)+'\n');
 process.exit(0);
}
// Palette strictly from original 38 labeled authored toys.
const palette={};const stageBySpecies={Bear:'jazz-chord',Bunny:'tension',Cat:'guide-tone',Penguin:'ii-v-i'};
for(const f of fs.readdirSync(source).filter(x=>/^T([012][0-9]|3[0-8])_.*\.glb$/.test(x))){
 const [doc]=load(f.slice(0,-4));const node=doc.nodes.find(n=>n.extras?.species);const c=doc.materials.find(m=>m.name.startsWith('Boucle | '))?.name.split(' | ')[1];
 if(!node||!c)throw Error(f+' palette');const stage=stageBySpecies[node.extras.species];(palette[stage]??={})[node.extras.label]='#'+c;
}
fs.writeFileSync(path.join(out,'palette.json'),JSON.stringify(palette,null,2)+'\n');
const targets=[['T01_Bear_A','bear',true],['T15_Bunny_D','bunny',true],['T21_Cat_F4','cat',true],['T27_Penguin_Dm7','penguin',true],['A01_Machine','machine',false]];
const stats=targets.map(args=>optimize(...args));
fs.writeFileSync(path.join(out,'stats.json'),JSON.stringify(stats,null,2)+'\n');
