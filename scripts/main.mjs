import {expiryTracker,isEnding,setZoneFlag,worldActors} from "./lifecycle.mjs";
import { sees } from "./visibility.mjs";
import {loadCatalogs, registerTranslations, t, translationCredit, translationInfo} from "./i18n.mjs";
import { ID, body, creatureKey, entry, routeCovers, sourceBody, turnKey, within, selectedMoveTargets } from "./rules.mjs";
import { confirmWoodlandSave, configure, esc, setupInterface } from "./interface.mjs";
import { installCastHooks, resolveActivity } from "./activities.mjs";
import {installTemplateHooks,templatePoint,templateRow} from "./templates.mjs";
import {installZoneAttacks} from "./zone-attacks.mjs";
import {installMoveControl} from "./movement-ui.mjs";
import {guardianAuras} from "./guardian-aura.mjs";

const gm=()=>game.user?.isActiveGM;
const warn=e=>{ console.error(ID,e); ui.notifications.error(esc(t("zone.Error", {message:e.message ?? e}))); };
const affected=new Set();
const expiry=expiryTracker();
const auras=guardianAuras(sceneZones);
let syncing=false, dirty=false, resolution=Promise.resolve();
const activeEffect=e=>e && !e.disabled && !e.isSuppressed;
function live(effect,zone) {
  return activeEffect(effect) && !isEnding(effect) && effect.parent?.effects?.has(effect.id) &&
    (!zone.preset || game.settings.get(ID,zone.preset)) &&
    (!zone.concentration || effect.statuses.has(CONFIG.specialStatusEffects.CONCENTRATING)) &&
    (zone.expires==null || game.time.worldTime<zone.expires);
}
function sceneZones(scene) {
  const zones=[];
  if(!scene) return zones;
  for(const template of scene.templates) {
    const row=templateRow(template);
    if(row && live(row.effect,row.zone)) zones.push(row);
  }
  for(const source of scene.tokens) {
    if(!source.actor) continue;
    for(const effect of source.actor.effects) {
      const zone=effect.getFlag(ID,"zone");
      if(!zone || zone.templateId || zone.anchor==="template" || !live(effect,zone)) continue;
      if(source.uuid!==zone.sourceUuid) {
        if(zone.anchor==="fixed" || !source.actorLink) continue;
        if(scene.id===zone.sourceScene && scene.tokens.some(t=>t.uuid===zone.sourceUuid)) continue;
        if(scene.tokens.find(t=>t.actorLink && t.actorId===zone.actorId)?.id!==source.id) continue;
      }
      zones.push({source,effect,zone});
    }
  }
  return zones;
}
const center=({source,zone,template})=>template?templatePoint(template,zone):zone.anchor==="fixed"?zone.point:sourceBody(zone,source);
function eligible({source,zone},target) {
  return !!target?.actor && ["npc","character","vehicle","group"].includes(target.actor.type) &&
    ((zone.anchor!=="follow" && zone.includeSource) || creatureKey(target)!==creatureKey(source)) && !zone.exempt?.includes(creatureKey(target));
}
function requestSync() {
  if(!gm() || !game.ready || !canvas.scene) return;
  dirty=true;
  if(syncing) return;
  syncing=true;
  (async()=>{
    try { while(dirty && gm()) { dirty=false; await syncSpeeds(); } }
    catch(e){warn(e);} finally{syncing=false;}
  })();
}
function rememberMarkers() {
  if(!gm()) return;
  for(const actor of worldActors()) if(actor.effects.some(e=>e.getFlag(ID,"slow"))) affected.add(actor.uuid);
}
async function syncSpeeds() {
  const scene=canvas.scene;
  if(!scene) return;
  const wanted=new Map();
  const zones=sceneZones(scene).filter(({zone})=>(zone.preset??zone.traits)==="guardians");
  for(const t of scene.tokens) {
    if(zones.some(row=>eligible(row,t) && within(center(row),body(t),row.zone.radius))) wanted.set(t.actor.uuid,t.actor);
  }
  for(const uuid of new Set([...affected,...wanted.keys()])) {
    const actor=wanted.get(uuid) ?? await fromUuid(uuid);
    if(!actor){affected.delete(uuid);continue;}
    const slows=actor.effects.filter(e=>e.getFlag(ID,"slow"));
    if(wanted.has(uuid)) {
      affected.add(uuid);
      if(!slows.length) await actor.createEmbeddedDocuments("ActiveEffect",[{name:t("zone.Slow"),
        img:"icons/svg/wing.svg",transfer:false,flags:{[ID]:{slow:true}},changes:["walk","fly","swim","climb","burrow"].map(k=>({
          key:`system.attributes.movement.${k}`,mode:CONST.ACTIVE_EFFECT_MODES.MULTIPLY,value:"0.5",priority:50}))}]);
    } else {
      if(slows.length) await actor.deleteEmbeddedDocuments("ActiveEffect",slows.map(e=>e.id));
      affected.delete(uuid);
    }
  }
}
function currentCombat(scene) {
  const combat=game.combat;
  return combat?.started && (!combat.scene || combat.scene.id===scene.id) && combat.current?.combatantId ? combat : null;
}
function enqueue(row,target,key,contact=null,mover=null) {
  if(!eligible(row,target)) return;
  const visible=(row.zone.preset??row.zone.traits)!=="woodland" || sees(row.source,target,contact,mover);
  if(!visible) return;
  resolution=resolution.then(()=>trigger(row,[target],key)).catch(warn);
}
function hasAllowance(history,key,who,limit) {
  return history.filter(use=>use.key===key && use.who===who).length<limit;
}
async function trigger(row,targets,key) {
  const {source,effect,zone,template}=row, scene=template?.parent??source.parent;
  const valid=()=>gm() && live(effect,zone) && canvas.scene?.id===scene.id &&
    (template?scene.templates.has(template.id):scene.tokens.has(source.id));
  if(!valid()) return;
  const history=effect.getFlag(ID,"ledger")??[], seen=new Set(), confirmed=[];
  for(const target of targets) {
    const who=creatureKey(target);
    if(!scene.tokens.has(target.id) || seen.has(who) || !hasAllowance(history,key,who,zone.limit)) continue;
    seen.add(who);
    if((zone.preset??zone.traits)==="woodland" && !await confirmWoodlandSave(zone,source,target)) continue;
    confirmed.push(target);
  }
  if(!valid()) return;
  const batch=confirmed.filter(t=>scene.tokens.has(t.id));
  if(!batch.length) return;
  const reservations=batch.map(t=>({key,who:creatureKey(t),id:foundry.utils.randomID()}));
  // Retain preceding turns so a delayed end-turn hook cannot reopen a spent use.
  const keys=new Set([key]);
  for(let i=history.length-1;i>=0&&keys.size<4;i--) keys.add(history[i].key);
  await setZoneFlag(effect,"ledger",[...history.filter(use=>keys.has(use.key)),...reservations]);
  const present=valid()?batch.filter(t=>scene.tokens.has(t.id)):[];
  const cancelled=present.length?await resolveActivity(zone,source,present):[];
  if((cancelled.length || present.length!==batch.length) && gm() && effect.parent.effects.has(effect.id)) {
    const charged=new Set(present.map(creatureKey));
    for(const target of cancelled) charged.delete(creatureKey(target));
    const release=new Set(reservations.filter(use=>!charged.has(use.who)).map(use=>use.id));
    await setZoneFlag(effect,"ledger",(effect.getFlag(ID,"ledger")??[]).filter(use=>!release.has(use.id)));
  }
}
function appeared(row) {
  if(!row.zone.events.includes("appear")) return;
  const scene=game.scenes.get(row.zone.sourceScene);
  if(scene?.id!==canvas.scene?.id) return;
  const combat=currentCombat(scene);
  const key=combat?turnKey(combat,combat.current):`appear/${row.effect.uuid}`;
  for(const target of scene.tokens) if(within(center(row),body(target),row.zone.radius)) enqueue(row,target,key);
}
function moveCandidates(row,points,key,mode) {
  if(!key || !row.zone.events.includes("sweep")) return [];
  const history=row.effect.getFlag(ID,"ledger")??[];
  return row.template.parent.tokens.filter(target=>eligible(row,target) &&
    hasAllowance(history,key,creatureKey(target),row.zone.limit) &&
    routeCovers(points,body(target),row.zone.radius,mode) &&
    ((row.zone.preset??row.zone.traits)!=="woodland" || sees(row.source,target)));
}
function swept(row,points,key,mode,request,arrival) {
  if(!row.zone.events.includes("sweep")) return;
  resolution=resolution.then(async()=>{
    await arrival;
    if(!gm() || !live(row.effect,row.zone) || canvas.scene?.id!==row.template.parent.id) return;
    const targets=selectedMoveTargets(moveCandidates(row,points,key,mode),request);
    if(targets.length) await trigger(row,targets,key);
  }).catch(warn);
}
function moved(token,movement) {
  if(!gm() || token.parent.id!==canvas.scene?.id) return;
  requestSync();
  const combat=currentCombat(token.parent);
  if(!combat) return;
  const key=turnKey(combat,combat.current);
  const points=[movement.origin,...(movement.passed?.waypoints??[])];
  if(points.length===1 || points.at(-1).x!==movement.destination.x || points.at(-1).y!==movement.destination.y || points.at(-1).elevation!==movement.destination.elevation) points.push(movement.destination);
  for(const row of sceneZones(token.parent)) {
    const movingAura=row.source.id===token.id && row.zone.anchor==="follow";
    if(!row.zone.events.includes(movingAura?"sweep":"enter"))continue;
    const targets=movingAura?token.parent.tokens:[token];
    const path=points.map(point=>movingAura?sourceBody(row.zone,token,point):body(token,point));
    for(const target of targets) {
      if(!eligible(row,target)) continue;
      const fixed=movingAura?body(target):center(row);
      for(let i=1;i<points.length;i++) {
        const point=points[i];
        const hit=entry(path[i-1],path[i],fixed,row.zone.radius,point.action==="blink" || point.action==="teleport" || point.teleport===true);
        if(hit) enqueue(row,target,key,hit,token);
      }
    }
  }
}
function turnChanged(combat,previous,current) {
  if(!gm() || !previous?.combatantId || !previous.round || !combat.started ||
    (current.round<previous.round || (current.round===previous.round && current.turn<=previous.turn))) return;
  const target=combat.combatants.get(previous.combatantId)?.token;
  if(!target || target.parent.id!==canvas.scene?.id) return;
  for(const row of sceneZones(target.parent)) if(row.zone.events.includes("end") && within(center(row),body(target),row.zone.radius)) enqueue(row,target,turnKey(combat,previous));
}
Hooks.once("init",()=>{
  const i18n = {t, registerTranslations, translationInfo, translationCredit};
  game.modules.get(ID).api = {configure, i18n};
  loadCatalogs().catch(error=>console.warn(ID, error));
  Hooks.callAll(ID + ".translationsReady", i18n);
  installMoveControl({sceneZones,currentCombat,moveCandidates});
});
Hooks.once("setup",()=>setupInterface(()=>{auras.refresh();requestSync();}));
Hooks.once("ready",()=>{
  const splitAttack=installZoneAttacks(sceneZones,center);
  installCastHooks(splitAttack);
  installTemplateHooks({live,currentCombat,appeared,swept,warn});
  // Visuals run on every client, including players and clients joining mid-cast.
  for(const hook of ["canvasReady","createToken","deleteToken","updateWorldTime"]) Hooks.on(hook,auras.refresh);
  Hooks.on("drawToken",token=>{if(!token.isPreview) auras.refresh();});
  Hooks.on("updateToken",(_token,changes)=>{
    if(["width","height","hidden","actorId","actorLink"].some(key=>key in changes)) auras.refresh();
  });
  for(const hook of ["createActiveEffect","updateActiveEffect","deleteActiveEffect"]) Hooks.on(hook,e=>{
    if(e.getFlag(ID,"zone")) auras.refresh();
  });
  Hooks.on("canvasTearDown",auras.clear);
  auras.refresh();
  const startArea=effect=>{
    const zone=effect.getFlag(ID,"zone");
    if(!gm() || !zone || zone.templateId || zone.anchor==="template" || !zone.events.includes("appear") || !live(effect,zone)) return;
    const source=fromUuidSync(zone.sourceUuid);
    if(source) appeared({source,effect,zone});
  };
  Hooks.on("createActiveEffect",startArea);
  Hooks.on("updateActiveEffect",(effect,change)=>{
    if(foundry.utils.getProperty(change,`flags.${ID}.zone`)) startArea(effect);
  });
  Hooks.on("moveToken",moved);
  Hooks.on("combatTurnChange",turnChanged);
  for(const hook of ["canvasReady","createToken","deleteToken","updateCombat"]) Hooks.on(hook,requestSync);
  for(const hook of ["createActiveEffect","updateActiveEffect","deleteActiveEffect"]) Hooks.on(hook,e=>{
    if(e.getFlag(ID,"zone") || e.getFlag(ID,"slow")) requestSync();
  });
  for(const hook of ["createActiveEffect","updateActiveEffect"]) Hooks.on(hook,e=>{if(gm()) expiry.track(e);});
  Hooks.on("deleteActiveEffect",e=>expiry.forget(e));
  const expire=()=>expiry.expire().catch(warn);
  Hooks.on("updateWorldTime",expire);
  function refreshWorld() {
    if(!gm()) return;
    expiry.rebuild();
    rememberMarkers();
    expire();
    requestSync();
  }
  Hooks.on("userConnected",refreshWorld);
  Hooks.on("createToken",token=>{if(gm() && !token.actorLink && token.actor) for(const e of token.actor.effects) expiry.track(e);});
  Hooks.on("deleteToken",token=>{if(!token.actorLink && token.actor) for(const e of token.actor.effects) expiry.forget(e);});
  refreshWorld();
});
