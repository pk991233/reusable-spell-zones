import {endZone,removeZoneTemplate,setZoneFlag,worldActors} from "./lifecycle.mjs";
import {ID, feetPerUnit, sceneFeetPerPixel, routeLength, turnKey} from "./rules.mjs";
import {t} from "./i18n.mjs";
import {esc} from "./interface.mjs";
import {animateTemplateMove,pendingTemplateAnimation,stopTemplateAnimation} from "./movement-animation.mjs";

const confirmMoveQuery = ID + ".confirmMove";
const allowedWarnings = new Set(["move.BeforeNextTurn","move.ActionUsed"]);

function confirmOnMover({name,reasons}) {
  if(!Array.isArray(reasons) || !reasons.length || !reasons.every(key=>allowedWarnings.has(key))) return false;
  return foundry.applications.api.DialogV2.confirm({
    window:{title:t("move.ConfirmTitle",{name})},
    content:`<p>${reasons.map(key=>esc(t(key))).join("<br>")}</p><p>${esc(t("move.ConfirmPrompt"))}</p>`,
    yes:{label:t("move.ConfirmYes")},no:{label:t("move.ConfirmNo"),default:true},rejectClose:false
  });
}

export function circleAppearance(scene, zone) {
  return {t:"circle", distance:zone.radius / feetPerUnit(scene),
    fillColor:zone.preset==="rain" ? "#e45a22" : "#648abc"};
}

export function templatePoint(template, zone, at=template) {
  const scene=template.parent, unit=feetPerUnit(scene), scale=sceneFeetPerPixel(scene);
  return {x:at.x*scale,y:at.y*scale,z:at.elevation*unit,rx:0,ry:0,height:zone.height??0};
}

export function templateRow(template) {
  const uuid=template.getFlag(ID,"effect");
  if(!uuid) return null;
  const effect=fromUuidSync(uuid), zone=effect?.getFlag(ID,"zone");
  if(zone?.templateId!==template.id || zone.sourceScene!==template.parent.id) return null;
  const source=fromUuidSync(zone.sourceUuid) ?? {actor:effect.parent,actorLink:true,uuid:zone.sourceUuid,parent:template.parent};
  return {effect,zone,source,template};
}

export const position=doc=>({x:doc.x,y:doc.y,elevation:doc.elevation});
const samePosition=(a,b)=>a.x===b.x && a.y===b.y && a.elevation===b.elevation;
export function movementError(zone, from, to, combat, via=[]) {
  if(zone.moveRange>0 && routeLength([from,...via,to])>zone.moveRange+1e-6)
    return t("move.OverLimit",{distance:zone.moveRange});
  if(!zone.moveAction || !combat) return;
  if(combat.combatant?.token?.uuid!==zone.sourceUuid) return t("move.WrongTurn");
}
export function movementWarnings(zone,combat,actionUsed) {
  const reasons=[];
  if(!zone.moveAction || !combat) return reasons;
  const cast=zone.castTurn;
  if(cast?.combatId===combat.id && (combat.round<cast.round || (combat.round===cast.round && combat.turn<=cast.turn)))
    reasons.push("move.BeforeNextTurn");
  if(actionUsed) reasons.push("move.ActionUsed");
  return reasons;
}
export function moveError(template,row,from,to,combat) {
  const {zone}=row;
  return movementError(zone,templatePoint(template,zone,from),templatePoint(template,zone,to),combat);
}

export function installTemplateHooks({live,currentCombat,appeared,swept,warn}) {
  CONFIG.queries[confirmMoveQuery]=confirmOnMover;
  let writes=Promise.resolve();
  const pendingPrompts=new Set();
  const schedule=fn=>{if(game.user.isActiveGM) writes=writes.then(()=>game.user.isActiveGM && fn()).catch(warn);};
  async function ensure(effect) {
    const zone=effect.getFlag(ID,"zone");
    if(!zone?.templateId || !live(effect,zone)) return;
    const scene=game.scenes.get(zone.sourceScene);
    if(!scene || scene.templates.has(zone.templateId)) return;
    if(effect.getFlag(ID,"templateCreated")) return endZone(effect);
    const unit=feetPerUnit(scene), scale=1/sceneFeetPerPixel(scene);
    await scene.createEmbeddedDocuments("MeasuredTemplate",[{_id:zone.templateId,...circleAppearance(scene, zone),
      x:Math.round(zone.point.x*scale),y:Math.round(zone.point.y*scale),elevation:zone.point.z/unit,
      author:zone.userId,
      flags:{[ID]:{effect:effect.uuid}}}],{keepId:true});
    await setZoneFlag(effect,"templateCreated",true);
  }
  Hooks.on("preUpdateMeasuredTemplate",(template,change,options)=>{
    if(!template.getFlag(ID,"effect")) return;
    const row=templateRow(template);
    if(!row) return;
    if(row.zone.anchor==="fixed" && ["x","y","elevation"].some(k=>k in change && change[k]!==template[k])) {
      ui.notifications.warn(t("move.Fixed"));return false;
    }
    if("distance" in change || "t" in change) {
      if((change.distance??template.distance)!==template.distance || (change.t??template.t)!==template.t) {
        ui.notifications.warn(t("move.ResizeBeforeCast"));return false;
      }
    }
    if(!["x","y","elevation"].some(key=>key in change) || (options.zoneMove && game.user.isActiveGM)) return;
    const from=position(template),to={...from};
    for(const key of Object.keys(from)) if(key in change) {to[key]=change[key];delete change[key];}
    if(samePosition(from,to)) return;
    const combat=currentCombat(template.parent),turn=combat?turnKey(combat,combat.current):null;
    const revision=template.getFlag(ID,"moveRevision")??0, plan=options.zonePlan;
    if(plan && (!plan.from || plan.turn!==turn || plan.revision!==revision || !samePosition(plan.from,from))) {
      ui.notifications.warn(t("move.Changed"));return false;
    }
    const error=moveError(template,row,from,to,combat);
    if(error || !game.users.activeGM) {ui.notifications.warn(error??t("move.RequiresGM"));return false;}
    foundry.utils.setProperty(change,`flags.${ID}.moveRequest`,{id:foundry.utils.randomID(),from,to,turn,revision,
      mode:plan?.mode??row.zone.moveMode??"path",selection:plan?.selection??null,excluded:plan?.excluded??[],resolveTargets:plan?.resolveTargets!==false,via:[]});
  });
  async function confirmMove(template,request,user,row,reasons) {
    const key=JSON.stringify([template.uuid,request.id]);
    if(pendingPrompts.has(key)) return;
    pendingPrompts.add(key);
    try {
      const data={name:row.zone.name,reasons};
      const approved=await (user.isSelf?confirmOnMover(data):user.query(confirmMoveQuery,data));
      if(approved===true) schedule(()=>applyMove(template,request,user.id,reasons));
      else schedule(()=>{
        if(template.parent.templates.has(template.id) && template.getFlag(ID,"moveRequest")?.id===request.id)
          return template.unsetFlag(ID,"moveRequest");
      });
    } finally {pendingPrompts.delete(key);}
  }
  async function applyMove(template,request,userId,approved=[]) {
    const previous=pendingTemplateAnimation(template);
    if(previous) {
      previous.then(()=>schedule(()=>applyMove(template,request,userId,approved)));
      return;
    }
    const row=templateRow(template), user=game.users.get(userId);
    if(!row || row.zone.anchor==="fixed" || template.getFlag(ID,"moveRequest")?.id!==request.id ||
      !template.parent.templates.has(template.id) || !live(row.effect,row.zone) || !user?.active ||
      !(user.isGM || template.testUserPermission(user,"OWNER"))) return;
    const {from,to}=request, combat=currentCombat(template.parent);
    if(!to || !from || ![to.x,to.y,to.elevation].every(Number.isFinite) || !samePosition(from,template) ||
      request.revision!==(template.getFlag(ID,"moveRevision")??0) || !["path","end"].includes(request.mode) ||
      (request.selection!=null && !Array.isArray(request.selection)) ||
      (request.excluded!=null && !Array.isArray(request.excluded)) ||
      request.turn!==(combat?turnKey(combat,combat.current):null)) return;
    // Older requests and ordinary document updates describe one straight segment.
    const via=request.via??[];
    if(!Array.isArray(via) || via.some(p=>!p || ![p.x,p.y,p.elevation].every(Number.isFinite))) return;
    const route=[from,...via,to];
    const points=route.map(p=>templatePoint(template,row.zone,p));
    if(!routeLength(points)) return;
    const error=movementError(row.zone,points[0],points.at(-1),combat,points.slice(1,-1));
    if(error) return ui.notifications.warn(error);
    const moveTurn=combat && row.zone.moveAction ? request.turn : null;
    const midi=game.modules.get("midi-qol")?.active;
    const midiSpent=moveTurn && midi && row.source.actor.getFlag("midi-qol","actions")?.action;
    const reasons=movementWarnings(row.zone,combat,midiSpent || (moveTurn && template.getFlag(ID,"moveTurn")===moveTurn));
    if(reasons.some(reason=>!approved.includes(reason))) {
      // Keep other moves running while the initiating player or GM decides.
      confirmMove(template,request,user,row,reasons).catch(warn);
      return;
    }
    const revision=request.revision+1;
    await template.update({...position(to),[`flags.${ID}.moveTurn`]:moveTurn,
      [`flags.${ID}.moveRevision`]:revision,[`flags.${ID}.-=moveRequest`]:null},{zoneMove:true,zoneRoute:route});
    const arrival=animateTemplateMove(template,revision,route);
    if(combat && request.resolveTargets!==false && canvas.scene?.id===template.parent.id) {
      swept(row,points,request.turn,request.mode,request,arrival);
    }
    if(moveTurn && midi && !midiSpent) await row.source.actor.setFlag("midi-qol","actions.action",true);
  }
  Hooks.on("updateMeasuredTemplate",(template,change,options,userId)=>{
    if(options.zoneMove) {
      const revision=template.getFlag(ID,"moveRevision");
      if(game.users.get(userId)?.isGM && Number.isInteger(revision) && Array.isArray(options.zoneRoute))
        animateTemplateMove(template,revision,options.zoneRoute);
      return;
    }
    if(!game.user.isActiveGM) return;
    const id=foundry.utils.getProperty(change,`flags.${ID}.moveRequest.id`);
    if(!id) return;
    // Foundry can emit only the new id when the operator retries the same destination.
    const request=foundry.utils.deepClone(template.getFlag(ID,"moveRequest"));
    if(request?.id===id) schedule(()=>applyMove(template,request,userId));
  });
  Hooks.on("destroyMeasuredTemplate",stopTemplateAnimation);
  Hooks.on("createMeasuredTemplate",template=>{
    if(!game.user.isActiveGM) return;
    const row=templateRow(template);
    if(row && live(row.effect,row.zone)) appeared(row);
  });
  Hooks.on("deleteMeasuredTemplate",template=>schedule(async()=>{
    const row=templateRow(template);
    if(row) await endZone(row.effect);
  }));
  Hooks.on("deleteActiveEffect",effect=>schedule(async()=>{
    const z=effect.getFlag(ID,"zone"), template=game.scenes.get(z?.sourceScene)?.templates.get(z?.templateId);
    if(template) await removeZoneTemplate(template,effect.uuid);
  }));
  function effectChanged(effect) {
    const zone=effect.getFlag(ID,"zone");
    if(zone?.templateId) schedule(()=>ensure(effect));
  }
  Hooks.on("createActiveEffect",effectChanged);
  Hooks.on("updateActiveEffect",effectChanged);
  function reconcile() {
    schedule(async()=>{
      for(const scene of game.scenes) {
        for(const template of scene.templates) {
          const owner=template.getFlag(ID,"effect");
          if(owner && !templateRow(template)) await removeZoneTemplate(template,owner);
        }
      }
      for(const actor of worldActors()) for(const effect of actor.effects) if(effect.getFlag(ID,"zone")?.templateId) await ensure(effect);
    });
  }
  Hooks.on("userConnected",reconcile);
  Hooks.on("deleteToken",reconcile);
  reconcile();
}
