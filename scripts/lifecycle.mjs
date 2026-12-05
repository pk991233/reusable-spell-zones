import {ID} from "./rules.mjs";

export function worldActors() {
  const actors=new Set(game.actors.contents);
  for(const scene of game.scenes) for(const token of scene.tokens) {
    if(!token.actorLink && token.actor) actors.add(token.actor);
  }
  return actors;
}

const ending=new Map();
export const isEnding=effect=>ending.has(effect.uuid);

export async function setZoneFlag(effect,key,value) {
  const current=()=>!isEnding(effect) && effect.parent?.effects?.get(effect.id)===effect;
  if(!current()) return;
  try { await effect.setFlag(ID,key,value); }
  catch(error) { if(current()) throw error; }
}

function deleteOnce(document,collection,stillOwned) {
  if(ending.has(document.uuid)) return ending.get(document.uuid);
  const current=()=>collection?.get(document.id)===document && stillOwned();
  const done=Promise.resolve().then(async()=>{
    if(!game.user.isActiveGM || !current()) return;
    try { await document.delete(); }
    catch(error) { if(current()) throw error; }
  }).finally(()=>ending.delete(document.uuid));
  ending.set(document.uuid,done);
  return done;
}

export function endZone(effect) {
  return deleteOnce(effect,effect.parent?.effects,()=>effect.getFlag(ID,"zone"));
}

export function removeZoneTemplate(template,effectUuid) {
  return deleteOnce(template,template.parent?.templates,()=>template.getFlag(ID,"effect")===effectUuid);
}

// A scene can contain synthetic actors absent from game.actors. Rebuild when GM control changes.
export function expiryTracker() {
  const effects=new Map();
  function track(effect) {
    if(effect.getFlag(ID,"zone")?.expires!=null) effects.set(effect.uuid,effect);
    else effects.delete(effect.uuid);
  }
  function rebuild() {
    effects.clear();
    for(const actor of worldActors()) for(const effect of actor.effects) track(effect);
  }
  async function expire() {
    if(!game.user.isActiveGM) return;
    for(const [uuid,effect] of effects) {
      if(effect.parent?.effects?.get(effect.id)!==effect) { effects.delete(uuid); continue; }
      const zone=effect.getFlag(ID,"zone");
      if(zone?.expires!=null && zone.expires<=game.time.worldTime) await endZone(effect);
    }
  }
  return {track,rebuild,expire,forget:effect=>effects.delete(effect.uuid)};
}
