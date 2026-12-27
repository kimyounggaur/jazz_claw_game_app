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
  onTarget = () => {}, onBusy = () => {}, onDisplay = () => {},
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
  const compact3d = globalThis.matchMedia?.("(pointer: coarse), (max-width: 720px)");

  const active = () => !destroyed && !paused && visible && !document.hidden && !!world && !!claw;
  const locked = () => !claw || isLocked(claw) || claw.state === 'miss' || claw.state === 'prize' || !!claw.homing;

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
        renderer = created;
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
          break;
        case 'slip':
          status('아깝게 미끄러졌어요…');
          break;
        case 'prize': {
          const prize = event.item.app.token;
          removeItem(world,event.item);
          restoreBoard();
          finishPrize(claw);
          release();
          status(`${prize.label} 획득!`);
          notifyBusy(false);
          // Callback may pause, open a modal, or replace the current mission.
          onCaught(prize,'claw');
          break;
        }
        case 'miss':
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
    if (!autoAim) return input.vector();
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
    const v = input.vector();
    const animate = !!autoAim || !!v.dx || !!v.dz || isAnimating(world)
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
  }

  function resume() {
    if (destroyed) return;
    paused = false; resize(); wake(); void prepareDisplay();
  }

  function reset() { setChoices(choices,seed,round3d); }

  function destroy() {
    if (destroyed) return;
    destroyed = true; release(); cancelFrame();
    observer?.disconnect(); intersection?.disconnect(); abort.abort();
    disposeRenderer();
    world = null; claw = null;
  }

  bind(playfield || canvas,'click',event=>{
    if (!active() || locked()) return;
    const bounds = canvas.getBoundingClientRect();
    const px = event.clientX-bounds.left, py = event.clientY-bounds.top;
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
    setChoices,reset,pause,resume,destroy,grab,select,setDisplay,
    get display(){return displayedView;},
    get busy(){return locked();},
    get target(){return target;},
  };
}
