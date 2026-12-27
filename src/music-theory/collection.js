// Collection data is deliberately independent of mission completion and
// contains only curriculum token identifiers, never personal information.
export const COLLECTION_KEY='jazz-claw:collection:v1';
const key=(stageId,tokenId)=>JSON.stringify([stageId,tokenId]);
export function catalogFor(stages){
  const entries=new Map();
  for(const stage of stages)for(const mission of stage.missions)for(const t of mission.choices){
    const k=key(stage.id,t.id);
    if(!entries.has(k))entries.set(k,{key:k,stageId:stage.id,tokenId:t.id,label:t.label});
  }
  return [...entries.values()];
}
export function normalizeCollection(value,stages){
  const entries=catalogFor(stages),valid=new Map(entries.map(e=>[e.key,e])),found=new Map();
  for(const row of Array.isArray(value?.items)?value.items:[]){
    const entry=valid.get(key(row?.stageId,row?.tokenId));if(!entry)continue;
    const old=found.get(entry.key);
    found.set(entry.key,{...entry,physical:!!(row.physical||old?.physical),learned:!!(row.learned||old?.learned)});
  }
  return {version:1,items:[...found.values()].filter(x=>x.physical||x.learned)};
}
export function readCollection(storage,stages){
  try{return normalizeCollection(JSON.parse(storage?.getItem(COLLECTION_KEY)||'null'),stages);}
  catch{return {version:1,items:[]};}
}
export function recordCollection(value,stages,stageId,tokenId,{physical=false,learned=false}={}){
  const entry=catalogFor(stages).find(e=>e.key===key(stageId,tokenId));if(!entry||!physical&&!learned)return value;
  const next=normalizeCollection(value,stages);
  const old=next.items.find(e=>e.key===entry.key);
  if(old){old.physical||=physical;old.learned||=learned;}
  else next.items.push({...entry,physical,learned});
  return next;
}
export function saveCollection(storage,value){try{storage?.setItem(COLLECTION_KEY,JSON.stringify(value));return Boolean(storage);}catch{return false;}}
export function clearCollection(storage){try{storage?.removeItem(COLLECTION_KEY);}catch{}return {version:1,items:[]};}
