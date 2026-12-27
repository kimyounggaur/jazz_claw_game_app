// Learning UI bridge. Uses the same simulation/controls as lesson-claw, while
// a curriculum round has a small deterministic set of always-reachable tokens.
import { createWorld, WORLD, stepWorld, removeItem, topItemAt, isAnimating } from '../world.js';
import {
  CLAW, createClaw, startGame, grab as grabClaw, updateClaw, finishPrize, isLocked,
} from '../claw.js';
import { createInput } from '../input.js';
import { mulberry32, toSeed } from '../rng.js';
import { renderLearningMachine, hitToken } from './token-renderer.js';

const NONE = Object.freeze({dx:0,dz:0});
const STATUS = {
  dropping: '집게가 내려가고 있어요…',
  closing: '토큰을 잡고 있어요…',
  lifting: '집게가 올라가요…',
  returning: '배출구로 돌아가요…',
  releasing: '토큰을 꺼내고 있어요…',
  miss: '아깝게 놓쳤어요. 다시 잡아 보세요!',
  prize: '토큰을 얻었어요!',
};

const spread = (start, end, count) => count === 0 ? []
  : count === 1 ? [(start + end) / 2]
    : Array.from({ length: count }, (_, i) => start+(end-start)*i/(count-1));

// With the same 100×60 world, all of the intended choices are placed apart.
// createWorld supplies the seeded token order and physical item state; the
// education-specific layout ensures labels and the required answer stay visible.
export function arrangeLearningWorld(choices, seed) {
  const apps = [...new Map(choices.map(token => [token.id, token])).values()]
    .map(token => ({id:token.id,name:token.label,category:'games',token}));
  const world = createWorld({apps, size:apps.length, seed, intro:false});
  let spots;
  const count = world.items.length;
  if (count <= 2) {
    spots = spread(40, 82, count).map(x => ({x,z:34}));
  } else if (count <= 9) {
    const front = Math.floor(count/2);
    const back = count-front;
    spots = [
      ...spread(15,85,back).map(x=>({x,z:49})),
      ...spread(33,89,front).map(x=>({x,z:13})),
    ];
  } else {
    const rows = [[15, 86, 50, 5],[14, 89, 32, 5],[33,89,13,4]];
    spots = rows.flatMap(([a,b,z,n]) => spread(a,b,n).map(x=>({x,z})));
    // More than fourteen choices are not used by v1.0 curriculum. They are
    // still offered in the direct list and remain in the simulation.
    while (spots.length < count) spots.push(null);
  }
  world.items.forEach((item, i) => {
    const p = spots[i];
    if (!p) return;
    Object.assign(item, p, {
      y:0,vy:0,delay:0,state:'settled',fallFrom:0,bounced:false,slides:0,slide:null,
    });
  });
  return world;
}

export function createLearningMachine({
  canvas, canvas3d = null, cabinet = null, root, controls, display = '3d',
  onCaught = () => {}, onMiss = () => {}, onStatus = () => {},
  onTarget = () => {}, onBusy = () => {}, onDisplay = () => {}, onCue = () => {}, quality = 'auto',
}) {
  if (!canvas || !controls) throw new TypeError('Learning machine requires canvas and controls.');
  const keyboardRoot = root || controls;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const playfield = canvas.parentElement;
  const abort = new AbortController();
  const directionButtons = Array.from(controls.querySelectorAll('button[data-dir]'));
  const grabButton = controls.querySelector('#grab-button,[data-action=grab]');
  if (grabButton) grabButton.dataset.action = 'grab';
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let choices = [], seed = 1, world = null, claw = null;
  let rng = mulberry32(seed);
  let paused = false, visible = true, destroyed = false, frameId = 0;
  let width = 1, height = 1, dpr = 1, hitboxes = [];
  let lastTime = 0, generation = 0, target = null, lastStatus = '', lastBusy = null;
  let autoAim = null;
  let renderer = null, preparedGeneration = -1, preparing = false;
  let preferredView = display === '2d' || !canvas3d ? '2d' : '3d';
  let displayedView = '2d', unavailable3d = false, round3d = {};
  let drawnInput = NONE;
  let last3dPaint = -Infinity, rendererVersion = 0;
  let qualityMode = ['auto','low','medium','high'].includes(quality)?quality:'auto';
  let pendingPrize=null, pendingTimer=0, demoLoading=false;
  let directVector=NONE, gesture=null, pointers=new Map(), blockClickUntil=0;
  const clip=(v,min,max)=>Math.max(min,Math.min(max,v));
  const gestureActive=()=>displayedView==='3d' && !!renderer;
  const mergedVector=()=>{const v=input.vector();return {dx:clip(v.dx+directVector.dx,-1,1),dz:clip(v.dz+directVector.dz,-1,1)};};

  const compact3d = globalThis.matchMedia?.("(pointer: coarse), (max-width: 720px)");

  const active = () => !destroyed && !paused && visible && !document.hidden && !!world && !!claw;
  const locked = () => !!pendingPrize || demoLoading || !!renderer?.isDemo?.() || !claw || isLocked(claw) || claw.state === 'miss' || claw.state === 'prize' || !!claw.homing;

  // Abortable facade for the shared input module, whose original API does not
  // expose listener teardown. Landing input behavior remains unchanged.
  const bind = (element, type, handler, options = {}) =>
    element.addEventListener(type,handler,{...options,signal:abort.signal});
  const rootProxy = {
    addEventListener:(...args)=>bind(keyboardRoot,...args),
    contains:node=>keyboardRoot.contains(node),
  };
  const input = createInput({
    root:rootProxy,
    ignore(event) {
      const origin = event.composedPath?.()[0] || event.target;
      return paused || destroyed || !!(event.ctrlKey || event.metaKey || event.altKey)
        || !(origin === canvas || origin === canvas3d || origin === keyboardRoot || origin?.id === 'stage-title' || controls.contains(origin));
    },
    onCommand(command) {
      if (command === 'move') {
        autoAim = null;
        if (active()) wake();
      } else if (command === 'grab' || command === 'start') {
        grab();
      } else if (command === 'blur') {
        release();
        canvas.blur(); canvas3d?.blur();
      }
    },
    onChange: () => { if (active()) wake(); },
  });
  for (const button of directionButtons) {
    input.bindDirectionButton({
      addEventListener:(...args)=>bind(button,...args),
      classList:button.classList,
    }, button.dataset.dir);
  }

  // A room is always playable with the legacy renderer. 3D loads lazily and
  // never owns the physics, curriculum, hit judgement or progress.
  function showDisplay(mode, reason = '') {
    displayedView = mode;
    last3dPaint = -Infinity;
    if (cabinet) cabinet.dataset.renderer = mode;
    onDisplay({mode, preferred: preferredView, reason});
  }

  function disposeRenderer() {
    const old = renderer;
    renderer = null;
    preparedGeneration = -1;
    ++rendererVersion;
    if (old) { try { old.dispose(); } catch {} }
  }

  function fail3d(reason = '3D 화면을 사용할 수 없어 2D로 전환했어요.') {
    if (destroyed || unavailable3d) return;
    unavailable3d = true;
    disposeRenderer();
    showDisplay('2d', reason);
    paint();
    wake();
  }

  function new3DCanvas() {
    if (!canvas3d || !canvas3d.isConnected) return;
    // A canvas whose WebGL context was lost is not guaranteed to be reusable.
    const next = canvas3d.cloneNode(false);
    next.removeAttribute('data-hits');
    canvas3d.replaceWith(next);
    canvas3d = next;
  }

  async function prepareDisplay() {
    if (destroyed || paused || !world || preferredView !== '3d' || unavailable3d || !canvas3d) return;
    if (renderer && preparedGeneration === generation) {
      showDisplay('3d');
      resize();
      wake();
      return;
    }
    if (preparing) return;
    preparing = true;
    showDisplay('loading');
    paint();
    const version = rendererVersion;
    try {
      if (!renderer) {
        const {createMachine3D} = await import('./machine-3d.js');
        if (destroyed || preferredView !== '3d' || unavailable3d || version !== rendererVersion) return;
        const created = await createMachine3D({
          canvas: canvas3d,
          onInvalidate: () => { if (version === rendererVersion) wake(); },
          onFailure: () => { if (version === rendererVersion) fail3d(); },
        });
        if (destroyed || unavailable3d || version !== rendererVersion) { created.dispose(); return; }
        renderer = created; renderer.setQuality?.(qualityMode);
      }
      const current = renderer;
      while (!destroyed && !unavailable3d && renderer === current && preferredView === '3d'
             && preparedGeneration !== generation) {
        const stamp = generation;
        const {stageId, goal} = round3d;
        await current.setRound(choices, stageId, goal);
        if (renderer !== current) return;
        preparedGeneration = stamp;
      }
      if (!destroyed && !paused && renderer && preferredView === '3d' && preparedGeneration === generation) {
        showDisplay('3d');
        resize();
        wake();
      }
    } catch (error) {
      if (!destroyed && !unavailable3d && version === rendererVersion) {
        if (preferredView === '3d') fail3d();
        else { unavailable3d = true; disposeRenderer(); }
      }
    } finally {
      preparing = false;
      if (!destroyed && !paused && !unavailable3d && preferredView === '3d'
          && preparedGeneration !== generation) void prepareDisplay();
    }
  }

  function setDisplay(mode) {
    if (destroyed || !canvas3d) return;
    preferredView = mode === '2d' ? '2d' : '3d';
    if (preferredView === '2d') {
      showDisplay('2d');
      paint();
      wake();
      return;
    }
    if (unavailable3d) {
      unavailable3d = false;
      new3DCanvas();
    }
    // If a previous asynchronous attempt is pending, its finalization will
    // pick up this latest preference before selecting a renderer.
    if (preparing) showDisplay('loading');
    else void prepareDisplay();
  }

  function release() {
    input.release();
    directVector=NONE;gesture=null;pointers.clear();
    for (const button of directionButtons) button.classList.remove('is-pressed');
    autoAim = null;
    drawnInput = NONE;
  }

  function notifyBusy(value = locked()) {
    if (lastBusy === value) return;
    lastBusy = value;
    onBusy(value);
  }

  function status(message) {
    if (message === lastStatus) return;
    lastStatus = message;
    onStatus(message);
  }

  function updateTarget() {
    const ready = claw && (claw.state === 'ready' || claw.state === 'moving') && !claw.homing;
    const item = ready ? topItemAt(world,claw.x,claw.z,claw.assist ? CLAW.ASSIST_REACH : 1)?.item : null;
    const next = item?.app.token || null;
    if (target !== next) {
      target = next;
      onTarget(target);
    }
    if(pendingPrize){status('수령함에서 인형을 꺼내고 있어요…');return;}
    if (ready) {
      const help = claw.assist ? ' · 잡기 도움 활성' : '';
      status(next ? `집게 아래: ${next.label}${help}` : `방향 버튼으로 토큰을 찾아보세요${help}.`);
    } else if (claw?.homing) status('집게를 준비하고 있어요…');
    else if (claw?.state && STATUS[claw.state]) status(STATUS[claw.state]);
  }

  function resize() {
    if (destroyed) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const nextDpr = Math.min(2, globalThis.devicePixelRatio || 1);
    if (width !== bounds.width || height !== bounds.height || dpr !== nextDpr) {
      width = bounds.width; height = bounds.height; dpr = nextDpr;
      canvas.width = Math.max(1,Math.round(width*dpr));
      canvas.height = Math.max(1,Math.round(height*dpr));
    }
    if (renderer && displayedView === '3d') {
      try { renderer.resize(width,height); } catch { fail3d(); }
    }
    paint();
    wake();
  }

  function paint() {
    if (destroyed || !world) return;
    if (renderer && displayedView === '3d') {
      if (!active() || width <= 1 || height <= 1) return;
      try {
        renderer.render(world,claw,drawnInput,target);
        last3dPaint = performance.now();
        return;
      } catch { fail3d(); return; }
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    hitboxes = renderLearningMachine(ctx,width,height,world,claw);
  }

  function restoreBoard() {
    // Restore the same harmless arrangement after every prize or miss. RNG
    // for the shared grab judge remains independent and continues advancing.
    world = arrangeLearningWorld(choices,seed);
  }

  function processEvents(events) {
    const stamp = generation;
    for (const event of events) {
      if (stamp !== generation || destroyed) return;
      switch (event.type) {
        case 'state':
          if (isLocked(claw)) release();
          if(['dropping','closing','lifting','returning','releasing'].includes(claw.state)) onCue(claw.state);
          break;
        case 'slip':
          onCue('slip');status('아깝게 미끄러졌어요…');
          break;
        case 'prize': {
          const prize = event.item.app.token;
          const visualRenderer=renderer;
          const delay=displayedView==='3d'&&!reduced?.matches
            ? clip(Number(visualRenderer?.notify?.('prize',{token:prize,item:event.item}))||0,0,1800):0;
          removeItem(world,event.item);
          restoreBoard();
          finishPrize(claw);
          release();
          onCue('prize');
          // Normally the rendered handoff finishes in 980 ms. On a slow GPU
          // it still needs a visible receiver/collection frame before the
          // lesson opens. Wait for the renderer, with a bounded fallback if
          // the canvas is offscreen, unavailable, or too slow.
          const deadline=performance.now()+Math.max(delay,2800);
          const complete=()=>{
            if (stamp!==generation||destroyed||paused) return;
            const handingOff=delay&&renderer===visualRenderer&&displayedView==='3d'&&renderer?.isHandoffActive?.();
            if(handingOff&&active()&&!reduced?.matches&&performance.now()<deadline){
              pendingTimer=setTimeout(complete,65);wake();return;
            }
            if(handingOff)visualRenderer.finishHandoff?.();
            pendingPrize=null;pendingTimer=0;
            status(`${prize.label} 획득!`);notifyBusy(false);
            // Callback may pause, open a modal, or replace the current mission.
            onCaught(prize,'claw');wake();
          };
          if(delay){pendingPrize=prize;status('수령함에서 인형을 꺼내고 있어요…');notifyBusy(true);pendingTimer=setTimeout(complete,delay);}
          else complete();
          break;
        }
        case 'miss':
          renderer?.notify?.('miss',{});onCue('miss');
          restoreBoard();
          release();
          status(STATUS.miss);
          onMiss({streak:event.streak});
          break;
        case 'assist':
          status('잡기 도움을 시작했어요. 토큰 아래에서 다시 시도하세요.');
          break;
        default: break;
      }
    }
  }

  function aimVector(dt) {
    if (!autoAim) return mergedVector();
    const dx = autoAim.x - claw.x, dz = autoAim.z - claw.z;
    if (Math.abs(dx) < .08 && Math.abs(dz) < .08) {
      autoAim = null; return NONE;
    }
    return {
      dx: Math.max(-1, Math.min(1, dx / Math.max(.01,CLAW.SPEED_X*dt))),
      dz: Math.max(-1, Math.min(1, dz / Math.max(.01,CLAW.SPEED_Z*dt))),
    };
  }

  function frame(now) {
    frameId = 0;
    if (!active()) { lastTime = 0; return; }
    const elapsed = lastTime ? Math.max(1/240,(now-lastTime)/1000) : 1/60;
    // Keep the established physics timestep limit, but compensate a bounded
    // amount of missed display time with substeps. A slow 3D draw must not
    // lengthen a grab animation by an entire order of magnitude. Never
    // accumulate an unbounded catch-up loop after a tab becomes inactive.
    let remaining = Math.min(displayedView === '3d' ? .2 : .043, elapsed);
    lastTime = now;
    const stamp = generation;
    do {
      const dt = Math.min(.043, remaining);
      remaining -= dt;
      stepWorld(world,dt);
      // The landing page goes into attraction animation after 30 seconds. A
      // learner can pause over a problem indefinitely without losing the target.
      if (claw.state === 'ready') claw.idle = 0;
      drawnInput = aimVector(dt);
      const events = updateClaw(claw,world,drawnInput,dt,rng);
      processEvents(events);
      if (stamp !== generation || destroyed) { wake(); return; }
    } while (remaining > .0001 && active());
    updateTarget(); notifyBusy();
    if (!active()) { if(displayedView !== '3d') paint(); lastTime = 0; return; }
    const v = mergedVector();
    const animate = !!pendingPrize || demoLoading || !!(displayedView==='3d'&&renderer?.isAnimating?.()) || !!autoAim || !!v.dx || !!v.dz || isAnimating(world)
      || claw.state !== 'ready' || claw.homing || claw.sway !== 0 || claw.swayV !== 0;
    // The shared simulation still runs each animation tick; only expensive
    // moving 3D frames are capped to ~30fps on mobile-class viewports.
    if (!animate || displayedView !== '3d' || !compact3d?.matches
        || performance.now() - last3dPaint >= 30) paint();
    if (animate) wake(); else lastTime = 0;
  }

  function wake() {
    if (active() && !frameId) frameId = requestAnimationFrame(frame);
  }

  function cancelFrame() {
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0; lastTime = 0;
  }

  function setChoices(next, nextSeed=1, info={}) {
    generation += 1;
    clearTimeout(pendingTimer);pendingTimer=0;pendingPrize=null;demoLoading=false;
    round3d = info;
    if (preferredView === '3d' && !unavailable3d) showDisplay('loading');
    cancelFrame(); release();
    choices = [...new Map((next || []).map(token=>[token.id,token])).values()];
    seed = typeof nextSeed === 'number' && Number.isFinite(nextSeed) ? nextSeed : toSeed(nextSeed);
    rng = mulberry32(seed ^ 0x7f4a7c15);
    restoreBoard();
    claw = createClaw();
    startGame(claw);
    // The new world starts with the shared home position, so no visible
    // homing movement is necessary to begin this problem.
    claw.homing = false;
    autoAim = null;
    target = null; onTarget(null);
    lastBusy = null; lastStatus = '';
    notifyBusy(false);
    resize(); updateTarget(); paint(); wake();
    void prepareDisplay();
  }

  function grab() {
    if (!active() || locked()) return false;
    release();
    const events = grabClaw(claw,world,rng,{quick:!!reduced?.matches});
    if (!events.length) return false;
    processEvents(events);
    updateTarget(); notifyBusy(); wake();
    return true;
  }

  function select(tokenId) {
    if (destroyed || paused || !world || locked()) return false;
    const token = choices.find(t=>t.id===tokenId);
    if (!token) return false;
    release();
    status(`${token.label} 선택!`);
    // Direct selection follows the same education callback as a caught item,
    // without invoking the probabilistic physical judge.
    onCaught(token,'list');
    paint();
    return true;
  }

  function pause() {
    if (destroyed) return;
    paused = true; release(); cancelFrame();
    if(pendingPrize){clearTimeout(pendingTimer);pendingPrize=null;pendingTimer=0;}
  }

  function resume() {
    if (destroyed) return;
    paused = false; resize(); wake(); void prepareDisplay();
  }

  function reset() { setChoices(choices,seed,round3d); }

  function destroy() {
    if (destroyed) return;
    destroyed = true; release(); cancelFrame();clearTimeout(pendingTimer);pendingPrize=null;
    observer?.disconnect(); intersection?.disconnect(); abort.abort();
    disposeRenderer();
    world = null; claw = null;
  }

  function setQuality(mode){
    if(!['auto','low','medium','high'].includes(mode))return;
    qualityMode=mode;renderer?.setQuality?.(mode);paint();wake();
  }
  function setView(view){
    if(!gestureActive()||locked())return false;
    release();renderer.setView?.(view);paint();wake();return true;
  }
  function resetCamera(){if(!gestureActive()||locked())return;renderer.resetCamera?.();paint();wake();}
  function zoomCamera(factor){if(!gestureActive()||locked())return;renderer.zoom?.(factor);paint();wake();}
  function notify(type,detail={}){
    if(gestureActive()){renderer.notify?.(type,detail);paint();wake();}
  }
  async function showDemo(){
    if(!gestureActive()||locked()||!renderer.showDemo)return false;
    const current=renderer,stamp=generation;
    demoLoading=true;notifyBusy(true);release();
    try { const ok=await current.showDemo();if(renderer!==current||stamp!==generation)return false;return ok!==false; }
    catch{return false;}
    finally{demoLoading=false;notifyBusy();wake();}
  }
  const localPoint=e=>{const r=canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
  const gestureNode=playfield||canvas;
  // Touch targets on the 3D model are mapped to the same deterministic input
  // paths as the accessible buttons. Pinch & orbit only alter the camera;
  // they do not change the underlying physical board or learned answer.
  bind(gestureNode,'pointerdown',event=>{
    if(!active()||locked()||!gestureActive()||event.target!==canvas3d||event.button>0)return;
    const p=localPoint(event);
    pointers.set(event.pointerId,p);
    try{gestureNode.setPointerCapture(event.pointerId);}catch{}
    if(pointers.size>=2){
      const [a,b]=[...pointers.values()];directVector=NONE;autoAim=null;
      gesture={kind:'pinch',distance:Math.hypot(a.x-b.x,a.y-b.y)};blockClickUntil=performance.now()+1000;
      event.preventDefault();wake();return;
    }
    let target=null;try{target=renderer.hitControl?.(p.x,p.y);}catch{}
    gesture={kind:target==='joystick'?'joystick':target==='grab'?'grab':'tap',id:event.pointerId,start:p,prev:p,moved:false};
    if(target){autoAim=null;blockClickUntil=performance.now()+1000;event.preventDefault();}
  });
  bind(gestureNode,'pointermove',event=>{
    if(!gesture||!pointers.has(event.pointerId)||!gestureActive()||locked())return;
    const p=localPoint(event);pointers.set(event.pointerId,p);
    if(gesture.kind==='pinch'&&pointers.size>=2){
      const [a,b]=[...pointers.values()];const distance=Math.hypot(a.x-b.x,a.y-b.y);
      if(gesture.distance>4&&distance>4)renderer.zoom?.(clip(distance/gesture.distance,.8,1.25));
      gesture.distance=distance;blockClickUntil=performance.now()+1000;event.preventDefault();wake();return;
    }
    if(event.pointerId!==gesture.id)return;
    const dx=p.x-gesture.start.x,dy=p.y-gesture.start.y;
    if(gesture.kind==='joystick'){
      directVector={dx:Math.abs(dx)<3?0:clip(dx/30,-1,1),dz:Math.abs(dy)<3?0:clip(-dy/30,-1,1)};
      autoAim=null;gesture.moved=true;
    }else if(gesture.kind!=='grab'&&(gesture.moved||Math.hypot(dx,dy)>8)){
      gesture.kind='orbit';gesture.moved=true;renderer.orbit?.(p.x-gesture.prev.x,p.y-gesture.prev.y);
    }
    gesture.prev=p;
    if(gesture.kind!=='tap'){blockClickUntil=performance.now()+1000;event.preventDefault();wake();}
  });
  function pointerEnd(event,cancelled=false){
    if(!pointers.has(event.pointerId))return;
    const g=gesture;const pt=localPoint(event);pointers.delete(event.pointerId);
    const kind=g?.kind;directVector=NONE;
    if(kind==='pinch'&&pointers.size){gesture={kind:'orbit',id:[...pointers.keys()][0],start:[...pointers.values()][0],prev:[...pointers.values()][0],moved:true};}
    else {gesture=null;pointers.clear();}
    if(kind==='grab'&&!cancelled&&Math.hypot(pt.x-g.start.x,pt.y-g.start.y)<18)grab();
    // Pointer capture retargets click to playfield. Make taps directly use
    // the shared aim path, and suppress the subsequent synthesized click.
    if(kind==='tap'&&!cancelled)aimAt(pt.x,pt.y);
    blockClickUntil=performance.now()+450;
    try{gestureNode.releasePointerCapture(event.pointerId);}catch{}
    wake();
  }
  bind(gestureNode,'pointerup',e=>pointerEnd(e));
  bind(gestureNode,'pointercancel',e=>pointerEnd(e,true));
  bind(gestureNode,'lostpointercapture',e=>pointerEnd(e,true));
  function aimAt(px,py){
    if (!active() || locked()) return;
    let hit;
    if (renderer && displayedView === '3d') {
      try { hit = renderer.hit(px,py); } catch { fail3d(); return; }
    } else hit = hitToken(hitboxes,px,py);
    if (!hit) return;
    release();
    if (reduced?.matches) {
      claw.x = hit.x; claw.z = hit.z;
      updateTarget(); paint();
    } else {
      autoAim = {x:hit.x,z:hit.z};
    }
    grabButton?.focus({preventScroll:true});
    wake();
  }
  bind(gestureNode,'click',event=>{
    if(performance.now()<blockClickUntil&&event.detail!==0)return;
    const p=localPoint(event);aimAt(p.x,p.y);
  });
  bind(window,'blur',()=>{release();});
  bind(document,'visibilitychange',()=>{
    if (document.hidden) {release();cancelFrame();}
    else wake();
  });
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  observer?.observe(canvas);
  if (!observer) bind(window,'resize',resize);
  const intersection = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting;
      if (!visible) {release();cancelFrame();}
      else {resize();wake();}
    },{threshold:0}) : null;
  intersection?.observe(canvas);

  showDisplay('2d');
  return {
    setChoices,reset,pause,resume,destroy,grab,select,setDisplay,setQuality,setView,resetCamera,zoomCamera,notify,showDemo,
    get display(){return displayedView;},
    get quality(){return renderer?.getQuality?.()||qualityMode;},
    get view(){return renderer?.getView?.()||'cabinet';},
    get busy(){return locked();},
    get target(){return target;},
  };
}
