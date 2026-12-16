import { ID, PRESETS, choosesExemptions, configFor, durationSeconds, needsTemplate } from "./rules.mjs";
import { castChoices, esc } from "./interface.mjs";
import {t} from "./i18n.mjs";

function transient(raw,actor) {
  const item=new CONFIG.Item.documentClass(raw,{parent:actor});
  item.prepareData();
  item.prepareFinalAttributes();
  return item;
}
const targetData = (type,count="") => ({override:true,prompt:false,template:{type:""},affects:{type,count}});
const pending = new Map();
const casting = new Set();

function sourceToken(activity,usage) {
  const actor=activity.actor;
  const explicit=usage?.token?.document ?? usage?.token ?? activity.item.actor.token;
  if (explicit?.documentName==="Token" && explicit.actor?.uuid===actor.uuid) return explicit;
  const token=canvas.tokens?.controlled.find(t=>t.actor?.uuid===actor.uuid)
    ?? actor.getActiveTokens().find(t=>t.document.parent===canvas.scene);
  return token?.document;
}
async function begin(activity,usage,dialog,message,config) {
  const source=sourceToken(activity,usage);
  if (!source) return ui.notifications.warn(t("zone.NeedCasterToken"));
  if (!game.users.activeGM) return ui.notifications.warn(t("zone.NeedGM"));
  const original=activity.item;
  const choices=await castChoices(config,source,source.actor.items.get(original.id) ?? original);
  if (!choices) return;
  const castId=foundry.utils.randomID();
  const raw=original.toObject();
  raw.flags[ID]={internal:"cast",castId};
  const start=raw.system.activities[activity.id];
  const duration=foundry.utils.deepClone(activity.duration.toObject?.() ?? activity.duration);
  const durationData={value:duration.value,units:duration.units,concentration:activity.duration.concentration,override:true};
  const minutes=PRESETS[config.preset]?.minutes ?? 10;
  if (config.preset) Object.assign(durationData,{value:String(minutes),units:"minute",concentration:true});
  else if(config.castDuration) Object.assign(durationData,config.castDuration);
  const carrier={...start,type:"utility",target:targetData("self"),duration:durationData,effects:[],roll:{prompt:false,formula:""},otherActivityId:"none"};
  raw.system.activities={[activity.id]:carrier};
  raw.effects=[];
  if(config.preset || config.castDuration) {
    const properties=new Set(raw.system.properties??[]);
    if(durationData.concentration) properties.add("concentration");
    else properties.delete("concentration");
    raw.system.properties=[...properties];
  }
  const clone=transient(raw,original.actor);
  const repeat=original.system.activities.get(config.repeat);
  const dc=Number(repeat?.save?.dc?.value ?? activity.save?.dc?.value ?? original.actor.system.abilities?.[activity.spellcastingAbility]?.dc ?? original.actor.system.attributes.spell?.dc);
  const context={source,original,choices,config,dc,seconds:durationSeconds(config.preset || config.castDuration ? durationData : activity.duration)};
  pending.set(castId,context);
  try {
    const result=await clone.system.activities.get(activity.id).use({...usage,create:{measuredTemplate:false},subsequentActions:false},dialog,message);
    if(context.write) await context.write;
    return result;
  } finally { pending.delete(castId); }
}
// dnd5e 5.0 stores usage metadata on the message flags. Later releases use message.system.
export function castMetadata(original, usage, results) {
  const message = results.message;
  const legacy = message?.flags?.dnd5e?.use;
  const concentrationId = message?.system?.concentration ?? legacy?.concentrationId;
  const level = Number(message?.system?.spellLevel ?? legacy?.spellLevel
    ?? (Number(original.system.level ?? 0) + Number(usage.scaling || 0)));
  return {concentrationId, level};
}

async function attach(context,activity,usage,results) {
  const {source,original,choices,config,dc,seconds}=context;
  const actor=source.actor;
  const {concentrationId,level}=castMetadata(original,usage,results);
  const concentration=actor.effects.get(concentrationId) ?? results.effects?.find(e=>
    actor.effects.has(e.id) && e.origin===original.uuid && e.statuses?.has(CONFIG.specialStatusEffects.CONCENTRATING));
  if ((config.preset || activity.duration.concentration) && !concentration) {
    ui.notifications.warn(t("zone.MissingConcentration")); return;
  }
  const zone={...config,...choices,dc,level,name:original.name,itemId:original.id,actorId:actor.id,
    sourceUuid:source.uuid,sourceScene:source.parent.id,userId:game.user.id,expires:seconds?game.time.worldTime+seconds:null,
    concentration:!!concentration};
  if (needsTemplate(zone)) zone.templateId=foundry.utils.randomID();
  const combat=game.combat;
  if(combat?.started && (!combat.scene || combat.scene.id===source.parent.id)) {
    zone.castTurn={combatId:combat.id,round:combat.round,turn:combat.turn,combatantId:combat.current.combatantId};
  }
  if(concentration) await concentration.setFlag(ID,"zone",zone);
  else await actor.createEmbeddedDocuments("ActiveEffect",[{name:original.name,img:original.img,origin:original.uuid,
    transfer:false,duration:seconds?{startTime:game.time.worldTime,seconds}:{},flags:{[ID]:{zone}}}]);
  const ownedItem=actor.items.get(original.id);
  if(ownedItem && choosesExemptions(config)) {
    await ownedItem.setFlag(ID,"lastExempt",{itemUuid:ownedItem.uuid,targets:choices.exempt});
  }
}
export function installCastHooks(splitAttack=()=>false) {
  Hooks.on("dnd5e.postUseActivity",(activity,usage,results)=>{
    const context=pending.get(activity.item.flags[ID]?.castId);
    if(context && !context.write) context.write=attach(context,activity,usage,results);
  });
  // Wrap each concrete implementation once. Midi registers the same class under several keys.
  const classes=new Set(Object.values(CONFIG.DND5E.activityTypes).map(t=>t.documentClass));
  const originalUses=new Map([...classes].map(c=>[c,c.prototype.use]));
  for (const [cls,originalUse] of originalUses) {
    Object.defineProperty(cls.prototype,"use",{configurable:true,writable:true,value:function(usage={},dialog={},message={}) {
      const config=!this.item.flags[ID]?.internal && this.item.actor && configFor(this.item);
      if (!config || config.start!==this.id) {
        const activity=splitAttack(this,usage) ? this.clone({attackRollPerTarget:"always"},{keepId:true}) : this;
        return originalUse.call(activity,usage,dialog,message);
      }
      if (casting.has(this.uuid)) return;
      casting.add(this.uuid);
      return begin(this,usage,dialog,message,config).finally(()=>casting.delete(this.uuid));
    }});
  }
}

export function repeatItem(zone,source,targetCount=1) {
  const item=source.actor.items.get(zone.itemId);
  if(!item) return;
  const raw=item.toObject(), id=zone.repeat || foundry.utils.randomID();
  const base=raw.system.activities[zone.repeat];
  if(!zone.preset && !base) return;
  const a=base ?? {_id:id};
  if(zone.preset) {
    const p=PRESETS[zone.preset];
    Object.assign(a,{type:"save",name:item.name,save:{ability:[p.save??"wis"],dc:{}},
      damage:{onSave:"half",parts:[{number:p.dice+Math.max(0,zone.level-p.base),denomination:8,
        types:[zone.type??p.damage??"force"],scaling:{mode:"",number:0}}]},effects:[],otherActivityId:"none"});
    raw.effects=[];
  }
  if(a.save && Number.isFinite(zone.dc)) a.save.dc={calculation:"",formula:String(zone.dc)};
  if(zone.traits==="guardians" && zone.type) for(const part of a.damage?.parts??[]) {
    if(part.types?.some(type=>["radiant","necrotic"].includes(type))) part.types=[zone.type];
  }
  Object.assign(a,{_id:id,activation:{type:"special",override:true},consumption:{spellSlot:false,targets:[],scaling:{allowed:false}},
    uses:{spent:0,max:"",recovery:[]},duration:{units:"inst",override:true,concentration:false},target:targetData("creature",String(targetCount)),
    range:{override:true,units:"any"},otherActivityId:"none"});
  raw._id=foundry.utils.randomID();
  raw.flags[ID]={internal:"repeat"};
  raw.flags["midi-qol"]={...raw.flags["midi-qol"],syntheticItem:true,noProvokeReaction:true};
  raw.flags.dnd5e={...raw.flags.dnd5e,scaling:zone.preset?0:Math.max(0,zone.level-Number(item.system.level??0))};
  raw.system.activities={[id]:a};
  raw.system.properties=raw.system.properties?.filter(p=>p!=="concentration") ?? [];
  if(raw.type==="spell" && zone.preset) raw.system.level=zone.level;
  return transient(raw,source.actor).system.activities.get(id);
}
// Return only targets whose reservation may be released after an explicit cancellation.
export async function resolveActivity(zone,source,targets) {
  const activity=repeatItem(zone,source,targets.length);
  if(!activity) {ui.notifications.warn(esc(t("zone.MissingBoundActivity",{name:zone.name})));return targets;}
  const usage={consume:false,concentration:{begin:false,end:false},create:{measuredTemplate:false},
    scaling:zone.preset?0:Math.max(0,zone.level-Number(source.actor.items.get(zone.itemId)?.system.level??0)),
    spell:{slot:`spell${zone.level}`},targets:new Set(targets.map(t=>t.object)),
    midiOptions:{targetUuids:targets.map(t=>t.uuid),ignoreUserTargets:true,configureDialog:false,
      workflowOptions:{targetConfirmation:"none",autoRollDamage:"always",fastForwardDamage:true,autoRollAttack:true,
        fastForwardAttack:true,noProvokeReaction:true,allowIncapacitated:true}}};
  if (game.modules.get("midi-qol")?.active && globalThis.MidiQOL?.completeActivityUse) {
    const result=await MidiQOL.completeActivityUse(activity,usage,{configure:false},{});
    // An indeterminate Midi timeout may already have applied damage. Keep that reservation.
    return result?.aborted ? targets : [];
  }
  if (activity.save && activity.damage && activity.save.ability.size===1) {
    const ability=[...activity.save.ability][0], dc=activity.save.dc.value;
    const cancelled=[],saves=[];
    for(const target of targets) {
      const rolls=await target.actor.rollSavingThrow({ability,target:dc},{configure:false},{data:{flavor:esc(t("zone.SaveRollFlavor",{name:zone.name,dc}))}});
      if(!rolls?.length) cancelled.push(target);
      else saves.push({target,multiplier:rolls[0].total<dc?1:({none:0,half:0.5,full:1}[activity.damage.onSave]??1)});
    }
    if(!saves.length) return cancelled;
    const damage=await activity.rollDamage({}, {configure:false}, {});
    for(const {target,multiplier} of saves) if(multiplier && damage?.length)
      await target.actor.applyDamage(damage.map(r=>({value:r.total,type:r.options.type,properties:new Set(r.options.properties??[])})),{multiplier});
    return cancelled;
  }
  return await activity.use(usage,{configure:false},{}) ? [] : targets;
}
