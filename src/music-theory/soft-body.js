/** Local-space XPBD deformable stuffing cage. The rigid/learning engine owns the
 * toy root; the cage is a secondary physical simulation, not a prize judge.
 * Each lattice sample is a massive particle. Nonlinear structural, shear,
 * bend and signed tetrahedral volume constraints couple neighboring particles;
 * the rendered plush surface is skinned to their trilinearly interpolated
 * displacements. All distances are in local metres, time in seconds. */
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const finite=(n,f=0)=>Number.isFinite(n)?n:f;
const EPS=1e-9;
const RADIAL_COS=[1,-.5,-.5],RADIAL_SIN=[0,Math.sqrt(.75),-Math.sqrt(.75)];
const EMPTY=Object.freeze({});
export const SOFT_BODY_QUALITY=Object.freeze({
  low:Object.freeze({dimensions:Object.freeze([2,3,2]),hz:30,iterations:3,maxSubsteps:3}),
  medium:Object.freeze({dimensions:Object.freeze([3,4,3]),hz:60,iterations:4,maxSubsteps:5}),
  high:Object.freeze({dimensions:Object.freeze([4,5,4]),hz:90,iterations:5,maxSubsteps:6})
});

/** Build once per toy and quality. `positions` is a stable packed xyz array;
 * index(x,y,z) = x + nx * (y + ny*z). No allocations in the step loop. */
export function createSoftBody({min=[-.075,0,-.055],max=[.075,.24,.055],quality='medium',mass=.13}={}){
  quality=SOFT_BODY_QUALITY[quality]?quality:'medium';
  const profile=SOFT_BODY_QUALITY[quality],dimensions=profile.dimensions;
  const nx=dimensions[0],ny=dimensions[1],nz=dimensions[2],count=nx*ny*nz;
  const lo=Object.freeze([finite(min[0],-.075),finite(min[1]),finite(min[2],-.055)]);
  const hi=Object.freeze([Math.max(lo[0]+.005,finite(max[0],.075)),Math.max(lo[1]+.005,finite(max[1],.24)),Math.max(lo[2]+.005,finite(max[2],.055))]);
  const sx=hi[0]-lo[0],sy=hi[1]-lo[1],sz=hi[2]-lo[2];
  const cx=(lo[0]+hi[0])*.5,cy=(lo[1]+hi[1])*.5,cz=(lo[2]+hi[2])*.5;
  const cap=Math.min(.09,Math.hypot(sx,sy,sz)*.32),contactCap=Math.min(.017,.28*Math.min(sx/(nx-1),sy/(ny-1),sz/(nz-1))),hz=profile.hz,h=1/hz,h2=h*h;
  const rest=new Float32Array(count*3),positions=new Float32Array(count*3),previous=new Float32Array(count*3),velocity=new Float32Array(count*3);
  const weights=new Float32Array(count),anchors=new Float32Array(count);
  const idx=(x,y,z)=>x+nx*(y+ny*z);
  // A uniformly filled box lattice has fractional mass on faces/edges;
  // integration weights use the trapezoidal quadrature of the regular grid.
  let total=0;
  for(let z=0;z<nz;z++)for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
    const i=idx(x,y,z),k=i*3,tx=x/(nx-1),ty=y/(ny-1),tz=z/(nz-1);
    rest[k]=lo[0]+tx*sx;rest[k+1]=lo[1]+ty*sy;rest[k+2]=lo[2]+tz*sz;
    const m=(x===0||x===nx-1?.5:1)*(y===0||y===ny-1?.5:1)*(z===0||z===nz-1?.5:1);weights[i]=m;total+=m;
    // The stuffed center is more firmly sprung to the moving toy root than
    // the extremities. It is a finite elastic attachment, not a fixed node.
    const interior=1-Math.max(Math.abs(tx-.5),Math.abs(ty-.5),Math.abs(tz-.5))*1.35;
    anchors[i]=460+Math.max(0,interior)*230;
  }
  mass=clamp(finite(mass,.13),.015,2);
  for(let i=0;i<count;i++)weights[i]=total/(weights[i]*mass);
  const ai=[],bi=[],length=[],dCompliance=[];
  function addDistance(a,b,rel){
    const ka=a*3,kb=b*3;
    ai.push(a);bi.push(b);length.push(Math.hypot(rest[ka]-rest[kb],rest[ka+1]-rest[kb+1],rest[ka+2]-rest[kb+2]));
    dCompliance.push(rel*(weights[a]+weights[b])/3600);
  }
  // Axial springs + both face diagonals and 3D diagonals resist stretching and
  // shearing; the second-neighbor springs resist bending without freezing it.
  for(let z=0;z<nz;z++)for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
    const a=idx(x,y,z);
    for(let dz=-1;dz<=1;dz++)for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      if(dz<0||(!dz&&dy<0)||(!dz&&!dy&&dx<=0))continue;
      const xx=x+dx,yy=y+dy,zz=z+dz;
      if(xx<0||xx>=nx||yy<0||yy>=ny||zz<0||zz>=nz)continue;
      const axes=Math.abs(dx)+Math.abs(dy)+Math.abs(dz);
      addDistance(a,idx(xx,yy,zz),axes===1?.11:axes===2?.20:.28);
    }
    if(x+2<nx)addDistance(a,idx(x+2,y,z),.40);
    if(y+2<ny)addDistance(a,idx(x,y+2,z),.40);
    if(z+2<nz)addDistance(a,idx(x,y,z+2),.40);
  }
  const da=new Uint16Array(ai),db=new Uint16Array(bi),dl=new Float32Array(length),dc=new Float32Array(dCompliance),dlambda=new Float32Array(da.length);
  const ti=[],tRest=[],tCompliance=[];
  function addTetra(a,b,c,d){
    const ka=3*a,kb=3*b,kc=3*c,kd=3*d;
    const ux=rest[kb]-rest[ka],uy=rest[kb+1]-rest[ka+1],uz=rest[kb+2]-rest[ka+2];
    const vx=rest[kc]-rest[ka],vy=rest[kc+1]-rest[ka+1],vz=rest[kc+2]-rest[ka+2];
    const wx=rest[kd]-rest[ka],wy=rest[kd+1]-rest[ka+1],wz=rest[kd+2]-rest[ka+2];
    const bx=vy*wz-vz*wy,by=vz*wx-vx*wz,bz=vx*wy-vy*wx;
    const mx=wy*uz-wz*uy,my=wz*ux-wx*uz,mz=wx*uy-wy*ux;
    const zx=uy*vz-uz*vy,zy=uz*vx-ux*vz,zz=ux*vy-uy*vx;
    const vol=ux*bx+uy*by+uz*bz;if(Math.abs(vol)<1e-12)return;
    const ax=-bx-mx-zx,ay=-by-my-zy,az=-bz-mz-zz;
    const sum=(weights[a]*(ax*ax+ay*ay+az*az)+weights[b]*(bx*bx+by*by+bz*bz)+weights[c]*(mx*mx+my*my+mz*mz)+weights[d]*(zx*zx+zy*zy+zz*zz))/(vol*vol);
    ti.push(a,b,c,d);tRest.push(vol);
    // Compliance scaled by the rest-gradient norm makes the dimensionless
    // relative-volume constraint behave consistently on every lattice LOD.
    tCompliance.push(.17*sum/3600);
  }
  for(let z=0;z<nz-1;z++)for(let y=0;y<ny-1;y++)for(let x=0;x<nx-1;x++){
    const a=idx(x,y,z),b=idx(x+1,y,z),c=idx(x,y+1,z),d=idx(x+1,y+1,z),e=idx(x,y,z+1),f=idx(x+1,y,z+1),g=idx(x,y+1,z+1),q=idx(x+1,y+1,z+1);
    addTetra(a,b,d,q);addTetra(a,d,c,q);addTetra(a,c,g,q);addTetra(a,g,e,q);addTetra(a,e,f,q);addTetra(a,f,b,q);
  }
  const tetra=new Uint16Array(ti),tv=new Float32Array(tRest),tc=new Float32Array(tCompliance),tlambda=new Float32Array(tv.length);
  const stats={quality,particles:count,constraints:da.length+tv.length,distanceConstraints:da.length,volumeConstraints:tv.length,steps:0,substeps:0,contactsFloor:0,contactsJaw:0,contactsNeighbor:0,contactsWalls:0,maxDisplacement:0,maxStrain:0,volumeRatio:1,minVolumeRatio:1,sleeping:false};
  let accumulator=0,stable=0;
  // Preallocated contact basis (three radial claw planes, 120 degrees apart).
  const jawNormals=new Float32Array(9),wallPlanes=new Float32Array(16);
  let planeCount=0;
  let fx=0,fy=1,fz=0,fo=-Infinity,jx=0,jy=0,jz=0,jax=0,jay=1,jaz=0,gap=0,radius=0,jstrength=0;
  let contacts=null;
  function setContactConfig(o){
    // An arbitrary local floor plane is supported for a tilting prize; floorY
    // is the common fast path. The input plane can have a non-unit normal.
    fx=0;fy=1;fz=0;fo=Number.isFinite(o.floorY)?o.floorY:-Infinity;
    if(o.floor&&o.floor.normal&&Number.isFinite(o.floor.offset)){
      const n=o.floor.normal;const x=finite(n[0]),y=finite(n[1]),z=finite(n[2]);const len=Math.hypot(x,y,z);
      if(len>EPS){fx=x/len;fy=y/len;fz=z/len;fo=o.floor.offset/len;}
    }
    const jaw=o.jaw;jstrength=0;
    if(jaw&&jaw.center&&Number.isFinite(jaw.gap)){
      jx=finite(jaw.center[0]);jy=finite(jaw.center[1]);jz=finite(jaw.center[2]);gap=Math.max(0,jaw.gap);
      radius=clamp(finite(jaw.radius,sy*.28),.005,sy*.60);jstrength=clamp(finite(jaw.strength,1),0,1);
      jax=finite(jaw.axis?.[0]);jay=finite(jaw.axis?.[1],1);jaz=finite(jaw.axis?.[2]);const len=Math.hypot(jax,jay,jaz);
      if(len<EPS){jax=0;jay=1;jaz=0;}else{jax/=len;jay/=len;jaz/=len;}
      // Pick an x-ish radial basis perpendicular to the jaw axis.
      let ux=1-jax*jax,uy=-jax*jay,uz=-jax*jaz;let ul=Math.hypot(ux,uy,uz);
      if(ul<EPS){ux=-jaz*jax;uy=-jaz*jay;uz=1-jaz*jaz;ul=Math.hypot(ux,uy,uz);}
      ux/=ul;uy/=ul;uz/=ul;
      const vx=jay*uz-jaz*uy,vy=jaz*ux-jax*uz,vz=jax*uy-jay*ux;
      const angle=finite(jaw.angle),cs=Math.cos(angle),sn=Math.sin(angle);
      for(let q=0;q<3;q++){
        const u=RADIAL_COS[q]*cs-RADIAL_SIN[q]*sn,v=RADIAL_COS[q]*sn+RADIAL_SIN[q]*cs,k=q*3;
        jawNormals[k]=ux*u+vx*v;jawNormals[k+1]=uy*u+vy*v;jawNormals[k+2]=uz*u+vz*v;
      }
    }
    contacts=Array.isArray(o.contacts)?o.contacts:null;
    planeCount=0;
    if(Array.isArray(o.planes))for(let i=0;i<o.planes.length&&planeCount<4;i++){
      const p=o.planes[i],n=p?.normal;
      if(!n||!Number.isFinite(p.offset))continue;
      const x=finite(n[0]),y=finite(n[1]),z=finite(n[2]),len=Math.hypot(x,y,z);
      if(len<EPS)continue;
      const k=planeCount++*4;wallPlanes[k]=x/len;wallPlanes[k+1]=y/len;wallPlanes[k+2]=z/len;wallPlanes[k+3]=p.offset/len;
    }
  }
  function solveDistances(){
    for(let i=0;i<da.length;i++){
      const a=da[i],b=db[i],ka=a*3,kb=b*3;
      const x=positions[ka]-positions[kb],y=positions[ka+1]-positions[kb+1],z=positions[ka+2]-positions[kb+2];
      const len=Math.sqrt(x*x+y*y+z*z);if(len<EPS)continue;
      const wa=weights[a],wb=weights[b],alpha=dc[i]/h2,d=(-len+dl[i]-alpha*dlambda[i])/(wa+wb+alpha);dlambda[i]+=d;
      const sa=wa*d/len,sb=wb*d/len;
      positions[ka]+=x*sa;positions[ka+1]+=y*sa;positions[ka+2]+=z*sa;
      positions[kb]-=x*sb;positions[kb+1]-=y*sb;positions[kb+2]-=z*sb;
    }
  }
  function solveVolumes(barrierOnly=false){
    let corrected=0;
    for(let i=0,ti=0;i<tv.length;i++,ti+=4){
      const a=tetra[ti],b=tetra[ti+1],c=tetra[ti+2],d=tetra[ti+3],ka=a*3,kb=b*3,kc=c*3,kd=d*3;
      const ux=positions[kb]-positions[ka],uy=positions[kb+1]-positions[ka+1],uz=positions[kb+2]-positions[ka+2];
      const vx=positions[kc]-positions[ka],vy=positions[kc+1]-positions[ka+1],vz=positions[kc+2]-positions[ka+2];
      const wx=positions[kd]-positions[ka],wy=positions[kd+1]-positions[ka+1],wz=positions[kd+2]-positions[ka+2],inv=1/tv[i];
      const bx=(vy*wz-vz*wy)*inv,by=(vz*wx-vx*wz)*inv,bz=(vx*wy-vy*wx)*inv;
      const dx=(wy*uz-wz*uy)*inv,dy=(wz*ux-wx*uz)*inv,dz=(wx*uy-wy*ux)*inv;
      const ex=(uy*vz-uz*vy)*inv,ey=(uz*vx-ux*vz)*inv,ez=(ux*vy-uy*vx)*inv;
      const ax=-bx-dx-ex,ay=-by-dy-ey,az=-bz-dz-ez;
      const ratio=ux*bx+uy*by+uz*bz;
      if(barrierOnly&&ratio>=.18)continue;
      const wa=weights[a],wb=weights[b],wc=weights[c],wd=weights[d],alpha=barrierOnly?0:tc[i]/h2;
      const W=wa*(ax*ax+ay*ay+az*az)+wb*(bx*bx+by*by+bz*bz)+wc*(dx*dx+dy*dy+dz*dz)+wd*(ex*ex+ey*ey+ez*ez);
      if(!Number.isFinite(W)||W<EPS)continue;
      // Signed volume also penalizes inverted cells. Correction cap protects
      // against near-degenerate gradients after unusually hard impacts.
      const dlm=barrierOnly?(.20-ratio)/W:(1-ratio-alpha*tlambda[i])/(W+alpha);
      if(!barrierOnly)tlambda[i]+=dlm;else corrected++;
      const sa=wa*dlm,sb=wb*dlm,sc=wc*dlm,sd=wd*dlm,maxCorrection=.015;
      positions[ka]+=clamp(sa*ax,-maxCorrection,maxCorrection);positions[ka+1]+=clamp(sa*ay,-maxCorrection,maxCorrection);positions[ka+2]+=clamp(sa*az,-maxCorrection,maxCorrection);
      positions[kb]+=clamp(sb*bx,-maxCorrection,maxCorrection);positions[kb+1]+=clamp(sb*by,-maxCorrection,maxCorrection);positions[kb+2]+=clamp(sb*bz,-maxCorrection,maxCorrection);
      positions[kc]+=clamp(sc*dx,-maxCorrection,maxCorrection);positions[kc+1]+=clamp(sc*dy,-maxCorrection,maxCorrection);positions[kc+2]+=clamp(sc*dz,-maxCorrection,maxCorrection);
      positions[kd]+=clamp(sd*ex,-maxCorrection,maxCorrection);positions[kd+1]+=clamp(sd*ey,-maxCorrection,maxCorrection);positions[kd+2]+=clamp(sd*ez,-maxCorrection,maxCorrection);
    }
    return corrected;
  }
  function projectContacts(last,hardOnly=false){
    let floor=0,jaw=0,neighbor=0,walls=0;
    for(let i=0,k=0;i<count;i++,k+=3){
      let x=positions[k],y=positions[k+1],z=positions[k+2];
      if(!hardOnly&&jstrength>0){
        let dx=x-jx,dy=y-jy,dz=z-jz;
        const height=Math.abs(dx*jax+dy*jay+dz*jaz);
        // A prong can only squeeze a finite band at the torso. This avoids
        // unrealistically flattening the head and feet along infinite planes.
        const band=clamp(1-height/radius,0,1),strength=jstrength*band*(2-band);
        if(strength>0){
          for(let q=0;q<9;q+=3){
            const nx=jawNormals[q],ny=jawNormals[q+1],nz=jawNormals[q+2],penetration=dx*nx+dy*ny+dz*nz-gap;
            if(penetration<=EPS)continue;
            const m=Math.min(contactCap,penetration*strength);dx-=m*nx;dy-=m*ny;dz-=m*nz;jaw++;
          }
          x=jx+dx;y=jy+dy;z=jz+dz;
        }
      }
      if(!hardOnly&&contacts)for(let c=0;c<contacts.length&&c<8;c++){
        const hit=contacts[c];if(!hit?.center||!hit.radii)continue;
        const rx=Math.max(.005,finite(hit.radii[0])),ry=Math.max(.005,finite(hit.radii[1])),rz=Math.max(.005,finite(hit.radii[2]));
        const hx=finite(hit.center[0]),hy=finite(hit.center[1]),hz=finite(hit.center[2]);
        const dx=x-hx,dy=y-hy,dz=z-hz,r=Math.sqrt(dx*dx/(rx*rx)+dy*dy/(ry*ry)+dz*dz/(rz*rz));
        if(r>=1)continue;
        const strength=clamp(finite(hit.strength,1),0,1);if(strength===0)continue;
        if(r<EPS){x+=rx*strength;neighbor++;continue;}
        const correction=Math.min((1-r)/r*strength,.42);x+=dx*correction;y+=dy*correction;z+=dz*correction;neighbor++;
      }
      // Cap relative displacement rather than letting a failed frame poison
      // all subsequent solves. Only extraordinarily large forces reach this.
      const rx=rest[k],ry=rest[k+1],rz=rest[k+2];
      if(!Number.isFinite(x+y+z)){x=rx;y=ry;z=rz;}
      const ox=x-rx,oy=y-ry,oz=z-rz,d=Math.sqrt(ox*ox+oy*oy+oz*oz);
      if(d>cap){const a=cap/d;x=rx+ox*a;y=ry+oy*a;z=rz+oz*a;}
      for(let p=0;p<4*planeCount;p+=4){
        const nx=wallPlanes[p],ny=wallPlanes[p+1],nz=wallPlanes[p+2],depth=wallPlanes[p+3]-(x*nx+y*ny+z*nz);
        if(depth>EPS){const m=Math.min(depth,cap);x+=nx*m;y+=ny*m;z+=nz*m;walls++;}
      }
      const penetration=fo-(x*fx+y*fy+z*fz);
      if(penetration>EPS){const m=Math.min(penetration,cap);x+=fx*m;y+=fy*m;z+=fz*m;floor++;}
      positions[k]=x;positions[k+1]=y;positions[k+2]=z;
    }
    if(last){stats.contactsFloor+=floor;stats.contactsJaw+=jaw;stats.contactsNeighbor+=neighbor;stats.contactsWalls+=walls;}
  }
  function simulate(o){
    const gx=finite(o.gravity?.[0]),gy=finite(o.gravity?.[1],-9.81),gz=finite(o.gravity?.[2]);
    const ax=clamp(finite(o.acceleration?.[0]),-65,65),ay=clamp(finite(o.acceleration?.[1]),-65,65),az=clamp(finite(o.acceleration?.[2]),-65,65);
    const wx=clamp(finite(o.angularVelocity?.[0]),-18,18),wy=clamp(finite(o.angularVelocity?.[1]),-18,18),wz=clamp(finite(o.angularVelocity?.[2]),-18,18);
    const alx=clamp(finite(o.angularAcceleration?.[0]),-120,120),aly=clamp(finite(o.angularAcceleration?.[1]),-120,120),alz=clamp(finite(o.angularAcceleration?.[2]),-120,120);
    const angular=Math.abs(wx)+Math.abs(wy)+Math.abs(wz)+Math.abs(alx)+Math.abs(aly)+Math.abs(alz)>EPS;
    // Symplectic Euler prediction. Forces come from gravity and movement of
    // the toy's kinematic frame, as well as elastic stuffing attachments.
    const damping=Math.exp(-8.6*h);
    for(let i=0,k=0;i<count;i++,k+=3){
      const px=positions[k],py=positions[k+1],pz=positions[k+2];previous[k]=px;previous[k+1]=py;previous[k+2]=pz;
      const spring=anchors[i];let a=gx-ax+(rest[k]-px)*spring,b=gy-ay+(rest[k+1]-py)*spring,c=gz-az+(rest[k+2]-pz)*spring;
      if(angular){
        const rx=px-cx,ry=py-cy,rz=pz-cz;
        const ux=wy*rz-wz*ry,uy=wz*rx-wx*rz,uz=wx*ry-wy*rx;
        // Euler acceleration -alpha×r, centrifugal -omega×(omega×r),
        // and Coriolis -2 omega×v in the rotating local frame.
        a-=aly*rz-alz*ry+wy*uz-wz*uy+2*(wy*velocity[k+2]-wz*velocity[k+1]);
        b-=alz*rx-alx*rz+wz*ux-wx*uz+2*(wz*velocity[k]-wx*velocity[k+2]);
        c-=alx*ry-aly*rx+wx*uy-wy*ux+2*(wx*velocity[k+1]-wy*velocity[k]);
      }
      velocity[k]=clamp(velocity[k]*damping+clamp(a,-150,150)*h,-2,2);
      velocity[k+1]=clamp(velocity[k+1]*damping+clamp(b,-150,150)*h,-2,2);
      velocity[k+2]=clamp(velocity[k+2]*damping+clamp(c,-150,150)*h,-2,2);
      positions[k]+=velocity[k]*h;positions[k+1]+=velocity[k+1]*h;positions[k+2]+=velocity[k+2]*h;
    }
    dlambda.fill(0);tlambda.fill(0);
    // Interleave nonlinear constraints and unilateral contact projections.
    for(let iter=0;iter<profile.iterations;iter++){solveDistances();solveVolumes();projectContacts(iter===profile.iterations-1);}
    // Stuffing cannot collapse through itself even under an impossibly tight
    // jaw. A minimum signed cell-volume barrier has priority over compliant
    // jaw/neighbor constraints but retains the hard felt/glass boundaries.
    for(let iter=0;iter<2;iter++){if(!solveVolumes(true))break;projectContacts(false,true);}
    let maxSpeed=0;
    for(let i=0,k=0;i<count;i++,k+=3){
      let x=(positions[k]-previous[k])/h,y=(positions[k+1]-previous[k+1])/h,z=(positions[k+2]-previous[k+2])/h;
      // Friction and inelastic normal velocity on a contacted felt surface.
      if(fo> -Infinity&&positions[k]*fx+positions[k+1]*fy+positions[k+2]*fz<fo+.00018){
        const dot=x*fx+y*fy+z*fz;if(dot<0){x-=dot*fx;y-=dot*fy;z-=dot*fz;}
        x*=.68;y*=.68;z*=.68;
      }
      velocity[k]=clamp(x,-2,2);velocity[k+1]=clamp(y,-2,2);velocity[k+2]=clamp(z,-2,2);
      maxSpeed=Math.max(maxSpeed,velocity[k]**2+velocity[k+1]**2+velocity[k+2]**2);
    }
    stable=maxSpeed<.000004?stable+1:0;stats.sleeping=stable>=12;stats.steps++;
  }
  function computeStats(){
    let maxD=0,maxS=0,vol=0,minVol=Infinity;
    for(let k=0;k<positions.length;k+=3){
      const dx=positions[k]-rest[k],dy=positions[k+1]-rest[k+1],dz=positions[k+2]-rest[k+2];maxD=Math.max(maxD,dx*dx+dy*dy+dz*dz);
    }
    for(let i=0;i<da.length;i++){
      const a=3*da[i],b=3*db[i],x=positions[a]-positions[b],y=positions[a+1]-positions[b+1],z=positions[a+2]-positions[b+2];
      maxS=Math.max(maxS,Math.abs(Math.sqrt(x*x+y*y+z*z)/dl[i]-1));
    }
    for(let i=0,j=0;i<tv.length;i++,j+=4){
      const a=3*tetra[j],b=3*tetra[j+1],c=3*tetra[j+2],d=3*tetra[j+3];
      const ux=positions[b]-positions[a],uy=positions[b+1]-positions[a+1],uz=positions[b+2]-positions[a+2];
      const vx=positions[c]-positions[a],vy=positions[c+1]-positions[a+1],vz=positions[c+2]-positions[a+2];
      const wx=positions[d]-positions[a],wy=positions[d+1]-positions[a+1],wz=positions[d+2]-positions[a+2];
      const ratio=(ux*(vy*wz-vz*wy)+uy*(vz*wx-vx*wz)+uz*(vx*wy-vy*wx))/tv[i];vol+=ratio;minVol=Math.min(minVol,ratio);
    }
    stats.maxDisplacement=Math.sqrt(maxD);stats.maxStrain=maxS;stats.volumeRatio=tv.length?vol/tv.length:1;stats.minVolumeRatio=tv.length?minVol:1;
  }
  function step(dt,o=EMPTY){
    // Bound catch-up work after backgrounding or a stalled GPU frame.
    accumulator=Math.min(accumulator+clamp(finite(dt),0,profile.maxSubsteps*h),profile.maxSubsteps*h);
    const n=Math.min(profile.maxSubsteps,Math.floor((accumulator+EPS)/h));stats.substeps=n;
    if(!n)return stats;
    accumulator=Math.max(0,accumulator-n*h);stats.contactsFloor=stats.contactsJaw=stats.contactsNeighbor=stats.contactsWalls=0;
    setContactConfig(o);for(let i=0;i<n;i++)simulate(o);computeStats();return stats;
  }
  function reset(){
    positions.set(rest);previous.set(rest);velocity.fill(0);dlambda.fill(0);tlambda.fill(0);accumulator=stable=0;
    stats.steps=stats.substeps=stats.contactsFloor=stats.contactsJaw=stats.contactsNeighbor=stats.contactsWalls=0;stats.maxDisplacement=stats.maxStrain=0;stats.volumeRatio=stats.minVolumeRatio=1;stats.sleeping=false;
  }
  function wake(){stable=0;stats.sleeping=false;}
  function copyStateFrom(other){
    if(!other?.positions||!other?.rest)return;
    const compatible=other.positions.length===positions.length&&other.dimensions?.every((v,i)=>v===dimensions[i])&&other.min?.every((v,i)=>Math.abs(v-lo[i])<EPS)&&other.max?.every((v,i)=>Math.abs(v-hi[i])<EPS);
    if(compatible){positions.set(other.positions);if(other.velocities?.length===velocity.length)velocity.set(other.velocities);else velocity.fill(0);}
    else if(typeof other.deformPoint==='function'){
      // Quality may change while the toy is mid-air. Re-skin the new cage
      // from the previous continuous field, including any compression.
      for(let k=0;k<rest.length;k+=3)other.deformPoint(rest[k],rest[k+1],rest[k+2],positions,k);
      velocity.fill(0);
    }else return;
    previous.set(positions);accumulator=0;wake();computeStats();
  }
  // Point/cpu skin helpers keep the same x-fastest trilinear convention as
  // the GPU skinning code. The authored point outside the box keeps its own
  // position; only its sampled displacement is clamped to the cage boundary.
  function deformPoint(x,y,z,out,index=0){
    const gx=clamp((x-lo[0])/sx*(nx-1),0,nx-1),gy=clamp((y-lo[1])/sy*(ny-1),0,ny-1),gz=clamp((z-lo[2])/sz*(nz-1),0,nz-1);
    const ix=Math.min(nx-2,Math.floor(gx)),iy=Math.min(ny-2,Math.floor(gy)),iz=Math.min(nz-2,Math.floor(gz));
    const tx=gx-ix,ty=gy-iy,tz=gz-iz;let a=x,b=y,c=z;
    for(let q=0;q<8;q++){
      const dx=q&1,dy=q>>1&1,dz=q>>2&1,weight=(dx?tx:1-tx)*(dy?ty:1-ty)*(dz?tz:1-tz),k=3*idx(ix+dx,iy+dy,iz+dz);
      a+=(positions[k]-rest[k])*weight;b+=(positions[k+1]-rest[k+1])*weight;c+=(positions[k+2]-rest[k+2])*weight;
    }
    out[index]=a;out[index+1]=b;out[index+2]=c;return out;
  }
  reset();return {min:lo,max:hi,dimensions,quality,rest,positions,velocities:velocity,stats,step,reset,wake,copyStateFrom,deformPoint};
}

/** Optional prebound CPU path and diagnostic tests. No allocations in deform. */
export function bindSoftVertices(body,vertices){
  const [nx,ny,nz]=body.dimensions,lo=body.min,hi=body.max;
  const count=vertices.length/3,indices=new Uint16Array(count*8),weights=new Float32Array(count*8);
  for(let i=0,k=0,j=0;i<count;i++,k+=3,j+=8){
    const gx=clamp((vertices[k]-lo[0])/(hi[0]-lo[0])*(nx-1),0,nx-1),gy=clamp((vertices[k+1]-lo[1])/(hi[1]-lo[1])*(ny-1),0,ny-1),gz=clamp((vertices[k+2]-lo[2])/(hi[2]-lo[2])*(nz-1),0,nz-1);
    const x=Math.min(nx-2,Math.floor(gx)),y=Math.min(ny-2,Math.floor(gy)),z=Math.min(nz-2,Math.floor(gz));const tx=gx-x,ty=gy-y,tz=gz-z;
    for(let q=0;q<8;q++){
      const a=q&1,b=q>>1&1,c=q>>2&1;indices[j+q]=3*(x+a+nx*(y+b+ny*(z+c)));weights[j+q]=(a?tx:1-tx)*(b?ty:1-ty)*(c?tz:1-tz);
    }
  }
  return {vertices:new Float32Array(vertices),indices,weights};
}
export function deformSoftVertices(body,binding,target){
  const p=body.positions,r=body.rest,{vertices,indices,weights}=binding;
  for(let k=0,j=0;k<vertices.length;k+=3,j+=8){
    let x=vertices[k],y=vertices[k+1],z=vertices[k+2];
    for(let q=0;q<8;q++){
      const n=indices[j+q],w=weights[j+q];x+=(p[n]-r[n])*w;y+=(p[n+1]-r[n+1])*w;z+=(p[n+2]-r[n+2])*w;
    }
    target[k]=x;target[k+1]=y;target[k+2]=z;
  }
  return target;
}
