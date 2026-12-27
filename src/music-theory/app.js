import {STAGES} from './content.js';
import {evaluateSelection,describeCombination,isMissionComplete,guideMotion} from './rules.js';
import {createLearningMachine} from './engine-adapter.js';
import {createAudio} from './audio.js';
import {catalogFor,readCollection,recordCollection,saveCollection,clearCollection} from './collection.js';
import {readProgress,saveProgress,clearProgress,completeMission,stageComplete,stageUnlocked,coreMissions} from './progress.js';

const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const n=document.createElement(tag); if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const button=(cls,text,action)=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',action);return b;};
let storage;try{storage=globalThis.localStorage;}catch{}
const displayKey='jazz-claw:display:v1';
const qualityKey='jazz-claw:quality:v1',vibrationKey='jazz-claw:vibration:v1';
let qualityMode='auto',vibration=false;
try {const q=storage?.getItem(qualityKey);if(['auto','low','medium','high'].includes(q))qualityMode=q;vibration=storage?.getItem(vibrationKey)==='true';}catch{}
$('quality-select').value=qualityMode;$('vibration-toggle').checked=vibration;
const catalog=catalogFor(STAGES);
let collection=readCollection(storage,STAGES);
let learning=null,learningLoading=null,learningVisible=false,lessonAnimation=null,desiredNotes=[];
let collectionWasOpen=false,collectionFocus=null,resultPending=false,resultTimer=0;
let displayPreference='3d';
try { if(storage?.getItem(displayKey)==='2d') displayPreference='2d'; } catch {}
const queryView=new URLSearchParams(location.search).get('view');
if(queryView==='2d'||queryView==='3d')displayPreference=queryView;
let progress=readProgress(storage,STAGES), stageIndex=0, missionIndex=0, mission=null;
let selected={},activeSlot=null,hintCount=0,attempts=0,physicalMisses=0,solved=false,busy=false,dialogWasOpen=false,activeBeforeDialog=null,lastCombination=null,lastFeedback='';
const announce=msg=>{$('announcer').textContent=msg;};
const emit=(name,detail)=>document.dispatchEvent(new CustomEvent('music-theory:'+name,{detail,bubbles:true}));
const audio=createAudio({getMuted:()=>progress.muted,onError:msg=>{announce(msg);$('feedback').textContent=msg;}});
const machine=createLearningMachine({
  canvas:$('machine-canvas'),canvas3d:$('machine-3d-canvas'),cabinet:$('cabinet'),root:$('play-screen'),controls:$('controls'),display:displayPreference,quality:qualityMode,
  onDisplay:({mode,preferred,reason})=>{
    const b=$('machine-view-toggle'),label=$('machine-view-label');
    const enabled=mode==='3d'||mode==='loading';
    b.textContent=enabled?'2D로 보기':'3D로 보기';
    b.setAttribute('aria-pressed',String(enabled));
    label.textContent=mode==='3d'?'3D 화면':mode==='loading'?'3D 준비 중 · 조작 가능':reason?'3D 미지원 · 2D 화면':'2D 화면';
    label.dataset.state=mode;
    label.title=reason;
    if(reason)announce(reason);
    if(mode==='3d'){
      learningVisible=true;void refreshLearning();
    }else if(mode==='2d'){
      learningVisible=false;learning?.setVisible(false);
      for(const id of ['rack-3d','piano-3d'])$(id).dataset.ready='false';
    }
    $('machine-options').dataset.mode=mode;queueMicrotask(()=>{if(mission)syncControls();});
  },
  onCue:type=>{
    if(!progress.muted&&type==='dropping')void audio.unlock().then(ok=>{if(ok)audio.effect(type);});
    else audio.effect(type);
    if(type==='prize')haptic([35,35,55]);else if(type==='miss')haptic(25);else if(type==='closing')haptic(18);
  },
  onCaught:(token,via)=>receive(token,via),
  onMiss:()=>{physicalMisses++;$('feedback').textContent='집게가 놓쳤어요. 음악 답안에는 반영되지 않습니다. 다시 잡아 보세요.';announce('집게가 놓쳤어요. 다시 시도할 수 있어요.');},
  onStatus:msg=>{$('machine-status').textContent=msg;},
  onTarget:token=>{if(token && !busy)$('machine-status').textContent='집게 아래: '+token.label;},
  onBusy:value=>{busy=value;syncControls();}
});
function haptic(pattern){
  if(vibration&&!matchMedia('(prefers-reduced-motion: reduce)').matches)try{navigator.vibrate?.(pattern);}catch{}
}
function persist(){saveProgress(storage,progress);}
async function ensureLearning(){
  if(learning)return learning;
  if(!learningLoading){
    learningLoading=import('./learning-3d.js').then(({createLearning3D})=>{
      learning=createLearning3D({rackCanvas:$('rack-3d'),pianoCanvas:$('piano-3d'),collectionCanvas:$('collection-3d'),
        onStatus:({panel,state})=>{
          if(panel==='collection')$('collection-3d-status').textContent=state==='unavailable'?'3D 전시를 사용할 수 없어요. 아래 도감은 이용할 수 있습니다.':state==='ready'?'':'3D 전시 준비 중';
        }});
      learning.setQuality(qualityMode);return learning;
    }).catch(()=>{learningLoading=null;$('collection-3d-status').textContent='3D 전시를 사용할 수 없어요. 아래 도감은 이용할 수 있습니다.';return null;});
  }
  return learningLoading;
}
async function refreshLearning(){
  if(!learningVisible||!mission)return;
  const view=await ensureLearning();
  if(!view||!learningVisible||!mission||$('collection-dialog').open)return;
  view.setVisible(true);
  view.setMission(mission,{...selected},activeSlot,lessonAnimation||{});
  view.setNotes(desiredNotes);
  lessonAnimation=null;
}
function syncCollectionCount(){
  $('collection-count').textContent=collection.items.length+'/'+catalog.length;
  $('collection-progress').textContent=`총 ${catalog.length}개 학습 토큰 중 ${collection.items.length}개 수집 · 기계에서 직접 획득 ${collection.items.filter(e=>e.physical).length}개`;
}
function renderCollection(){
  syncCollectionCount();
  const filter=$('collection-filter').value, earned=new Map(collection.items.map(x=>[x.key,x]));
  $('collection-list').replaceChildren(...catalog.filter(x=>filter==='all'||filter===x.stageId).map(entry=>{
    const found=earned.get(entry.key),stage=STAGES.find(s=>s.id===entry.stageId),node=el('article','collection-entry'+(found?' earned':''));
    node.setAttribute('role','listitem');
    const pitch=entry.tokenId.startsWith('n:')?entry.tokenId.slice(2):entry.label;
    node.append(el('strong','',entry.label),el('span','',stage?.title.replace(' 인형뽑기','')+(pitch!==entry.label?' · '+pitch:'')),el('span','locked-label',found?(found.physical?'집게 획득':'학습 획득'):'미수집'));
    return node;
  }));
}
async function openCollection(){
  if(busy||resultPending||$('collection-dialog').open)return;
  collectionFocus=document.activeElement;collectionWasOpen=true;
  if(mission)machine.pause();
  renderCollection();$('collection-species').value='all';$('collection-accessory').checked=true;$('collection-accessory').disabled=true;
  $('collection-dialog').showModal();
  if(mission)learning?.setVisible(false);
  const view=await ensureLearning();
  if(view&&$('collection-dialog').open){
    view.setVisible(false);
    view.showCollection({captured:collection.items});
    if($('collection-species').value!=='all')previewAccessory();
  }
}
function previewAccessory(){
  const species=$('collection-species').value;
  $('collection-accessory').disabled=species==='all'||species==='bear';
  learning?.setCollectionAccessory({species,enabled:$('collection-accessory').checked});
}

function currentStage(){return STAGES[stageIndex];}
function activeToken(id){return mission?.choices.find(t=>t.id===id);}
function remainingSlot(){return mission.slots.find(s=>!s.initial&&selected[s.id]!==s.expected)?.id||null;}
function seedFor(m){let hash=2166136261;for(const c of m.id)hash=Math.imul(hash^c.charCodeAt(0),16777619);return hash>>>0;}
function syncSound(){
  $('sound-toggle').textContent=progress.muted?'소리 켜기':'소리 끄기';
  $('sound-toggle').setAttribute('aria-pressed',String(!progress.muted));
}
function syncControls(){
  const locked=busy||resultPending||solved||!mission||$('result-dialog').open;
  $('grab-button').disabled=locked;
  for(const b of $('controls').querySelectorAll('[data-dir]'))b.disabled=locked;
  for(const b of $('token-list').querySelectorAll('button'))b.disabled=locked;
  $('reset-mission').disabled=busy||resultPending||!mission;
  $('machine-view-toggle').disabled=busy||resultPending||!mission||$('result-dialog').open;
  const in3D=machine?.display==='3d';
  for(const id of ['view-room','view-cabinet','view-controls','camera-zoom-out','camera-reset','camera-zoom-in','demo-button'])$(id).disabled=busy||resultPending||!in3D;
  $('play-collection').disabled=busy||resultPending;
  $('quality-select').disabled=busy||resultPending||!in3D;
  $('machine-options').dataset.mode=machine?.display||'2d';
  $('next-button').disabled=!solved||busy;
  $('next-button').hidden=!solved;
  if(solved)$('next-button').textContent=missionIndex===currentStage().missions.length-1?'단계 선택':'다음 문제';
  $('hint-button').disabled=solved||!mission;
}
function renderMap(){
  $('stage-list').replaceChildren(...STAGES.map((s,i)=>{
    const unlocked=stageUnlocked(progress,STAGES,i),complete=stageComplete(progress,s);
    const done=coreMissions(s).filter(m=>(progress.completed[s.id]||[]).includes(m.id)).length;
    const b=button('stage-card'+(complete?' complete':'')+(!unlocked?' locked':''),'',()=>openStage(i));
    b.disabled=!unlocked;b.dataset.stage=s.id;b.setAttribute('aria-label',s.title+', '+(complete?'완료':unlocked?'연습 가능':'이전 단계 완료 후 열림'));
    const mark=el('span','stage-number',complete?'✓':String(i+1).padStart(2,'0'));
    const content=el('span','stage-card-copy');content.append(el('strong','',s.title),el('span','stage-description',s.description));
    const meta=el('span','stage-meta',complete?'복습':unlocked?done+' / '+coreMissions(s).length:'잠김');
    const character=el('span','stage-character');character.setAttribute('aria-hidden','true');
    b.append(character,mark,content,meta);return b;
  }));
  $('resume-button').hidden=!progress.recentStage;
  syncCollectionCount();syncSound();
}
function resume(){
  const i=STAGES.findIndex(s=>s.id===progress.recentStage);
  if(i<0||!stageUnlocked(progress,STAGES,i)){openStage(0);return;}
  const j=STAGES[i].missions.findIndex(m=>m.id===progress.recentMission);
  openStage(i,Math.max(0,j));
}
function openStage(index,at){
  if(!stageUnlocked(progress,STAGES,index))return;
  stageIndex=index;
  const stage=STAGES[index];
  if(at==null){const completed=progress.completed[stage.id]||[];at=stage.missions.findIndex(m=>!completed.includes(m.id));if(at<0)at=0;}
  $('stage-map').hidden=true;$('play-screen').hidden=false;
  emit('stage-open',{stageId:stage.id});openMission(at);
  $('stage-title').focus?.();
}
function showMap(){
  clearTimeout(resultTimer);resultPending=false;audio.stop();learningVisible=false;learning?.setVisible(false);machine.pause();if($('result-dialog').open)$('result-dialog').close();
  mission=null;solved=false;$('play-screen').hidden=true;$('stage-map').hidden=false;renderMap();$('start-button').focus();
}
function displayGoal(m) {
  // The machine's readout repeats only context supplied to the learner.
  // Ear-training and progression missions must not reveal their answers.
  if(m.mode==='listen')return 'LISTEN';
  if(m.stageId==='guide-tone')return 'GUIDE TONES';
  if(m.stageId==='ii-v-i')return 'ii · V · I';
  const explicit=m.comparison?.target?.find(frame=>frame.label && m.prompt.includes(frame.label));
  return explicit?.label||m.baseLabel||'JAZZ';
}
function openMission(index){
  clearTimeout(resultTimer);resultPending=false;audio.stop();desiredNotes=[];lessonAnimation=null;if($('result-dialog').open)$('result-dialog').close();
  missionIndex=index;mission=currentStage().missions[index];
  selected=Object.fromEntries(mission.slots.filter(s=>s.initial).map(s=>[s.id,s.initial]));
  activeSlot=remainingSlot();hintCount=0;attempts=0;physicalMisses=0;solved=false;lastCombination=null;lastFeedback='';busy=false;
  progress.recentStage=currentStage().id;progress.recentMission=mission.id;persist();
  $('stage-title').textContent=currentStage().title;
  $('progress-label').textContent=(index+1)+' / '+currentStage().missions.length;
  $('prompt').textContent=mission.prompt;$('context').textContent=mission.context||'';
  $('hint-text').textContent='';$('hint-text').hidden=true;$('feedback').textContent='원하는 토큰을 뽑아 조합판을 완성해 보세요.';
  $('listen-target').hidden=!mission.comparison?.target?.length;
  $('listen-target').textContent=mission.mode==='listen'?'문제 듣기':'목표 소리 듣기';
  $('listen-base').hidden=!mission.comparison?.base?.length;
  $('token-list').hidden=true;$('list-toggle').setAttribute('aria-expanded','false');
  renderSlots();renderChoices();syncControls();machine.setChoices(mission.choices,seedFor(mission),{stageId:mission.stageId,goal:displayGoal(mission)});machine.resume();
  emit('mission-open',{missionId:mission.id,stageId:mission.stageId,mode:mission.mode});
  announce(mission.prompt);
}
function renderChoices(){
  $('token-list').replaceChildren(...mission.choices.map(token=>{
    const b=button('token-option',token.label,()=>machine.select(token.id));b.dataset.tokenId=token.id;b.setAttribute('aria-label',token.label+' 선택');return b;
  }));
}
function renderSlots(animateSlot=null,animateToken=null){
  if(!mission)return;
  const wrap=$('slots');wrap.dataset.mode=mission.mode;
  wrap.replaceChildren(...mission.slots.map(s=>{
    const token=activeToken(selected[s.id]);
    const b=button('slot'+(token?' filled':'')+(token&&!s.initial?(selected[s.id]===s.expected?' correct':' wrong'):'')+(s.id===activeSlot?' selected':''), '',()=>{
      if(s.initial||busy||resultPending||solved)return;activeSlot=s.id;renderSlots();announce(s.label+' 선택');
    });
    b.dataset.slotId=s.id;if(s.id===animateSlot)b.classList.add('incoming');
    if(s.column!=null){b.dataset.column=String(s.column); b.style.gridColumn=String(s.column+1);}
    if(s.voice){b.dataset.voice=s.voice; b.style.gridRow=s.voice==='upper'?'1':'2';}
    b.append(el('span','slot-label',s.label),el('strong','slot-value',token?.label||'＋'));
    if(mission.mode==='guide'&&s.column>0){
      const prev=mission.slots.find(other=>other.voice===s.voice&&other.column===s.column-1);
      const movement=guideMotion(activeToken(selected[prev?.id]),token);
      if(movement)b.append(el('small','slot-motion',movement.label));
    }
    b.disabled=Boolean(s.initial)||solved;
    b.setAttribute('aria-pressed',String(s.id===activeSlot));
    b.setAttribute('aria-label',s.label+', '+(token?.label||'빈칸')+(s.initial?', 고정 음':token?(selected[s.id]===s.expected?', 정답':', 다시 확인할 음'):''));
    return b;
  }));
  if(animateToken)lessonAnimation={animateTokenId:animateToken,animateSlotId:animateSlot};
  if(learningVisible)void refreshLearning();
}
function combination(){return describeCombination(mission,selected);}
function receive(token,via){
  if(!mission||solved||resultPending||!activeSlot||!token||!activeToken(token.id)||$('result-dialog').open)return;
  const slot=activeSlot,check=evaluateSelection(mission,slot,token.id);
  if(check.valid===false)return;
  selected[slot]=token.id;attempts++;
  lastCombination=combination();lastFeedback=check.explanation||'';
  collection=recordCollection(collection,STAGES,mission.stageId,token.id,{physical:via==='claw',learned:check.correct});
  saveCollection(storage,collection);syncCollectionCount();
  if(via==='claw')emit('token-caught',{stageId:mission.stageId,tokenId:token.id});
  emit('answer-checked',{stageId:mission.stageId,missionId:mission.id,correct:check.correct,inputMode:via,hintCount});
  if(check.correct){activeSlot=remainingSlot();solved=isMissionComplete(mission,selected);}
  if(solved){const was=stageComplete(progress,currentStage());completeMission(progress,currentStage(),mission);persist();if(!was&&stageComplete(progress,currentStage()))emit('stage-complete',{stageId:currentStage().id,completedMissionIds:progress.completed[currentStage().id]});}
  $('feedback').textContent=solved?'완성했습니다! 소리와 구성음을 비교해 보세요.':check.correct?'맞았어요! 다음 빈칸을 채워 보세요.':lastFeedback||'다른 토큰을 선택해 보세요.';
  machine.notify(check.correct?'correct':'incorrect',{token});audio.effect(check.correct?'correct':'incorrect');
  renderSlots(via==='claw'?slot:null,via==='claw'?token.id:null);announce($('feedback').textContent);
  if(solved||!check.correct){
    // Let the real 3D rack's receiving animation finish before the modal.
    // The accessible/reduced-motion path remains immediate.
    if(via==='claw'&&machine.display==='3d'&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&learning){
      const stamp=mission;
      resultPending=true;machine.pause();syncControls();
      const rack=$('rack-3d');
      if(rack.dataset.ready==='true'){
        const b=rack.getBoundingClientRect();
        if(b.top<0||b.bottom>innerHeight)rack.scrollIntoView({block:'nearest',behavior:'instant'});
      }
      resultTimer=setTimeout(()=>{if(mission===stamp&&resultPending){resultPending=false;openResult(check.correct);}},760);
    }else openResult(check.correct);
  }else syncControls();
}
function asFrames(combo){
  if(combo?.frames?.length)return combo.frames;
  return combo?.notes?.length?[{notes:combo.notes,label:combo.label||'현재 조합'}]:[];
}
async function play(frames,id){
  if(!frames?.length)return;
  if(progress.muted){
    const message='소리가 꺼져 있어요. 상단에서 소리를 켜면 들을 수 있습니다.';
    $('feedback').textContent=message;
    if($('result-dialog').open)$('result-explanation').textContent=[lastFeedback,solved?mission.explanation:'',message].filter(Boolean).join(' ');
    announce(message);return;
  }
  const ok=await audio.play(frames,{onFrame:frame=>{
    desiredNotes=frame.notes||[];learning?.setNotes(desiredNotes);if($('result-dialog').open)renderPiano(frame.notes);
  },onEnd:()=>{desiredNotes=lastCombination?.notes||[];learning?.setNotes(desiredNotes);if($('result-dialog').open)renderPiano(desiredNotes);}});
  if(ok)emit('audio-played',{comparisonId:id});
}
function renderPiano(notes){
  desiredNotes=notes||[];learning?.setNotes(desiredNotes);
  const p=$('result-keyboard');p.replaceChildren();
  if(!notes?.length)return;
  const min=Math.floor(Math.min(...notes)/12)*12;
  const max=Math.max(min+23,Math.floor(Math.max(...notes)/12)*12+11);
  const black=new Set([1,3,6,8,10]), pc=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
  const count=Array.from({length:max-min+1},(_,i)=>i+min).filter(n=>!black.has(n%12)).length;
  let whiteIndex=0;
  for(let n=min;n<=max;n++){
    const isBlack=black.has(n%12),active=notes.includes(n),key=el('span','piano-key'+(isBlack?' black':'')+(active?' active':''));
    const label=pc[n%12]+(Math.floor(n/12)-1);
    key.style.setProperty('--key-left',((isBlack?whiteIndex-.32:whiteIndex)*100/count)+'%');
    key.style.setProperty('--key-width',((isBlack?.64:1)*100/count)+'%');
    key.title=label;key.setAttribute('aria-hidden','true');if(!isBlack){whiteIndex++;if(n%12===0)key.textContent=label;}
    p.append(key);
  }
  p.setAttribute('aria-label','건반 표시: '+notes.map(n=>pc[n%12]+(Math.floor(n/12)-1)).join(', '));
}
function openResult(correct){
  activeBeforeDialog=document.activeElement;
  machine.pause();
  const combo=lastCombination||combination();
  $('result-title').textContent=combo?.label||(correct?'정답이에요':'선택한 음을 살펴보세요');
  $('result-notes').textContent=combo?.spelling||combo?.frames?.map(f=>f.label+(f.spelling?' ('+f.spelling+')':'')).join(' → ')||'';
  if(combo?.description)$('result-notes').append(document.createTextNode(' · '+combo.description));
  $('result-explanation').textContent=[lastFeedback,solved?mission.explanation:''].filter(Boolean).join(' ');
  $('result-next').hidden=!solved;
  $('result-next').textContent=missionIndex===currentStage().missions.length-1?'단계 선택':'다음 문제';
  $('result-retry').textContent=solved?'다시 연습':'다시 선택';
  $('result-base').hidden=!mission.comparison?.base?.length;
  $('result-listen').hidden=!asFrames(combo).length;
  renderPiano(combo?.notes||asFrames(combo)[0]?.notes||[]);
  $('result-dialog').showModal();dialogWasOpen=true;if(learningVisible)void refreshLearning();syncControls();$('result-close').focus();
}
function closeResult(){
  if($('result-dialog').open)$('result-dialog').close();
}
function retryResult(){
  if(solved){closeResult();openMission(missionIndex);return;}
  if(activeSlot&&!mission.slots.find(s=>s.id===activeSlot)?.initial)delete selected[activeSlot];
  closeResult();renderSlots();syncControls();
}
function next(){
  if(!solved)return;
  closeResult();
  if(missionIndex+1<currentStage().missions.length){openMission(missionIndex+1);}
  else{showMap();}
}
$('result-dialog').addEventListener('close',()=>{
  if(!dialogWasOpen)return;
  dialogWasOpen=false;audio.stop();if(mission&&!$('play-screen').hidden){machine.resume();syncControls();}
  if(activeBeforeDialog?.isConnected&&!activeBeforeDialog.disabled)activeBeforeDialog.focus();else if(mission)$('list-toggle').focus();
});
$('start-button').addEventListener('click',()=>openStage(0));
$('resume-button').addEventListener('click',resume);
$('stage-back').addEventListener('click',showMap);
$('sound-toggle').addEventListener('click',()=>{progress.muted=!progress.muted;persist();syncSound();if(progress.muted)audio.stop();else void audio.unlock();});
$('reset-progress').addEventListener('click',()=>{if(confirm('이 음악 게임의 학습 기록과 인형 도감을 초기화할까요?')){progress=clearProgress(storage);collection=clearCollection(storage);showMap();}});
$('list-toggle').addEventListener('click',()=>{const list=$('token-list');list.hidden=!list.hidden;$('list-toggle').setAttribute('aria-expanded',String(!list.hidden));if(!list.hidden)list.querySelector('button:not(:disabled)')?.focus();});
$('grab-button').addEventListener('click',()=>machine.grab());
$('machine-view-toggle').addEventListener('click',()=>{
  const next=machine.display==='3d'||machine.display==='loading'?'2d':'3d';
  try { storage?.setItem(displayKey,next); } catch {}
  machine.setDisplay(next);syncControls();
});
$('quality-select').addEventListener('change',()=>{
  qualityMode=$('quality-select').value;try{storage?.setItem(qualityKey,qualityMode);}catch{}
  machine.setQuality(qualityMode);learning?.setQuality(qualityMode);
});
$('vibration-toggle').addEventListener('change',()=>{vibration=$('vibration-toggle').checked;try{storage?.setItem(vibrationKey,String(vibration));}catch{}if(vibration)haptic(20);});
for(const id of ['view-room','view-cabinet','view-controls'])$(id).addEventListener('click',event=>{
  const b=event.currentTarget;if(machine.setView(b.dataset.camera)){
    for(const other of document.querySelectorAll('[data-camera]'))other.setAttribute('aria-pressed',String(other===b));
    $('machine-options').open=false;
  }
});
$('camera-zoom-out').addEventListener('click',()=>machine.zoomCamera(.86));
$('camera-zoom-in').addEventListener('click',()=>machine.zoomCamera(1.16));
$('camera-reset').addEventListener('click',()=>{machine.resetCamera();for(const b of document.querySelectorAll('[data-camera]'))b.setAttribute('aria-pressed',String(b.dataset.camera==='cabinet'));});
$('demo-button').addEventListener('click',async()=>{
  $('machine-options').open=false;const ok=await machine.showDemo();
  if(!ok)announce('3D 시연을 불러오지 못했습니다. 기존 게임은 계속 할 수 있어요.');
});
for(const id of ['open-collection','play-collection'])$(id).addEventListener('click',()=>{$('machine-options').open=false;void openCollection();});
$('collection-close').addEventListener('click',()=>$('collection-dialog').close());
$('collection-filter').addEventListener('change',renderCollection);
$('collection-species').addEventListener('change',previewAccessory);
$('collection-accessory').addEventListener('change',previewAccessory);
$('collection-dialog').addEventListener('close',()=>{
  if(!collectionWasOpen)return;collectionWasOpen=false;learning?.hideCollection();
  if(mission&&!$('play-screen').hidden){machine.resume();if(learningVisible)void refreshLearning();}
  if(collectionFocus?.isConnected)collectionFocus.focus();
});
const qualityNames={low:'절전',medium:'표준',high:'고품질'};
function syncQualityIndicator(){
  const canvas=$('machine-3d-canvas'),q=canvas?.dataset.quality,soft=canvas?.dataset.softBody;
  const text=$('cabinet').dataset.renderer==='3d'&&q
    ? '현재 '+(qualityNames[q]||q)+(soft==='pbd-lattice'?' · 연체 물리'+(matchMedia('(prefers-reduced-motion: reduce)').matches?' (동작 줄임)':''):'')
    : '';
  if($('quality-effective').textContent!==text)$('quality-effective').textContent=text;
}
const qualityObserver=new MutationObserver(syncQualityIndicator);
qualityObserver.observe($('cabinet'),{subtree:true,attributes:true,attributeFilter:['data-quality','data-soft-body','data-soft-quality','data-renderer'],childList:true});
document.addEventListener('click',event=>{if($('machine-options').open&&!$('machine-options').contains(event.target))$('machine-options').open=false;});
$('hint-button').addEventListener('click',()=>{if(!mission)return;const h=mission.hints||[];hintCount++;$('hint-text').hidden=false;$('hint-text').textContent=h[Math.min(hintCount-1,h.length-1)]||'현재 화음과 목표 음을 다시 살펴보세요.';announce($('hint-text').textContent);});
$('listen-target').addEventListener('click',()=>play(mission?.comparison?.target,mission.id+':target'));
$('listen-base').addEventListener('click',()=>play(mission?.comparison?.base,mission.id+':base'));
$('listen-combo').addEventListener('click',()=>{if(mission)play(asFrames(combination()),mission.id+':current');});
$('reset-mission').addEventListener('click',()=>openMission(missionIndex));
$('next-button').addEventListener('click',next);
$('result-listen').addEventListener('click',()=>play(asFrames(lastCombination),mission.id+':result'));
$('result-base').addEventListener('click',()=>play(mission?.comparison?.base,mission.id+':base'));
$('result-retry').addEventListener('click',retryResult);
$('result-next').addEventListener('click',next);
$('result-close').addEventListener('click',closeResult);
document.addEventListener('visibilitychange',()=>{if(document.hidden)audio.stop();});
window.addEventListener('pagehide',event=>{if(!event.persisted){qualityObserver.disconnect();machine.destroy();learning?.dispose();}});
renderMap();machine.pause();
