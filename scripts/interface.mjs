import {t, translationCredit} from "./i18n.mjs";
import {choosePoint} from "./placement.mjs";
import { ID, PRESETS, EVENTS, asksForSave, choosesExemptions, configFor, creatureKey, presetKey } from "./rules.mjs";
import {inferDescription,plainDescription,planActivities} from "./description.mjs";

export const esc = value => String(value ?? "").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const option = (value,label,chosen) => `<option value="${esc(value)}" ${value===chosen?"selected":""}>${esc(label)}</option>`;
const field = (label,input) => `<label class="form-group"><span>${esc(label)}</span>${input}</label>`;
const dialog = () => foundry.applications.api.DialogV2;
const saveQuery = ID + ".confirmWoodlandSave"; // Keep the registered Foundry query ID.

function showSavePrompt({name, source, target, ability}) {
  const label=CONFIG.DND5E?.abilities?.[ability]?.label;
  const question=label ? t("ui.askAbilitySave",{source,target,ability:game.i18n.localize(label)})
    : t("ui.askTargetSave",{source,target});
  return dialog().confirm({
    window: {title: name},
    content: `<p>${esc(question)}</p>`,
    defaultYes: false, rejectClose: false
  });
}
export function setupInterface(onChange) {
  CONFIG.queries[saveQuery] = showSavePrompt;
  for (const [key, preset] of Object.entries(PRESETS)) game.settings.register(ID,key,{
    get name() { return t(key === "rain" ? "ui.preset" : "ui.preset2024", {name: preset.name}); },
    scope:"world", config:true, type:Boolean, default:true, onChange
  });
  game.settings.register(ID, "guardiansOnCast", {
    get name() { return t("ui.guardiansOnCast"); },
    get hint() { return t("ui.guardiansOnCastHint"); },
    scope:"world", config:true, restricted:true, type:Boolean, default:true
  });
  game.settings.register(ID, "woodlandSaveController", {
    get name() { return t("ui.woodlandController"); },
    get hint() { return [t("ui.woodlandControllerHint"), translationCredit()].filter(Boolean).join(" "); },
    scope: "world", config: true, restricted: true, type: String,
    get choices() { return {gm: t("ui.gm"), player: t("ui.player")}; }, default: "gm"
  });
  Hooks.on("getHeaderControlsApplicationV2",(sheet,controls)=>{
    if (!game.user.isGM || sheet.document?.documentName!=="Item" || !sheet.document.system.activities) return;
    controls.push({action:"configureSpellZone",label:t("ui.configure"),icon:"fa-solid fa-circle-nodes",onClick:()=>configure(sheet.document)});
  });
}
const editing=new WeakSet();
export async function configure(item) {
  if(!game.user.isGM || editing.has(item)) return;
  editing.add(item);
  try {return await editConfiguration(item);}
  finally {editing.delete(item);}
}
async function editConfiguration(item) {
  const saved = item.getFlag(ID,"config") ?? {};
  const config = configFor(item) ?? saved;
  const acts = item.system.activities.contents;
  let proposed=[];
  const select = (name,choices,value)=> `<select name="${name}">${choices.map(([id,label])=>option(id,label,value)).join("")}</select>`;
  const activitySelect = (name,value)=>select(name,[["",t("ui.chooseActivity")],...acts.map(a=>[a.id,a.name])],value??acts[0]?.id);
  const eventList = config.events ?? ["sweep","enter","end"];
  const numberField=(name,value)=>`<input type="number" name="${name}" min="0" step="any" value="${Number(value)||0}">`;
  const toggle=(name,value)=>`<input type="checkbox" name="${name}" ${value?"checked":""}>`;
  const content = [
    `<button type="button" data-zone-parse><i class="fa-solid fa-wand-magic-sparkles"></i> ${esc(t("ui.parse"))}</button>`,
    '<div data-zone-review role="status" style="white-space:pre-line" hidden></div>',
    field(t("ui.mode"),select("mode",[["auto",t("ui.automatic")],["custom",t("ui.custom")],["off",t("ui.off")]],saved.mode??"auto")),
    field(t("ui.start"),activitySelect("start",config.start)),
    field(t("ui.repeat"),activitySelect("repeat",config.repeat)),
    field(t("ui.saveOutcome"),select("draftOnSave",[["",t("ui.chooseOutcome")],["half",t("ui.half")],["none",t("ui.none")],["full",t("ui.full")]],"")),
    field(t("ui.anchor"),select("anchor",[["",t("ui.chooseAnchor")],["follow",t("ui.follow")],["fixed",t("ui.fixed")],["template",t("ui.template")]],config.anchor??"follow")),
    field(t("ui.radius"),`<input type="number" name="radius" min="0.1" step="any" required value="${Number(config.radius)||10}">`),
    field(t("ui.limit"),`<input type="number" name="limit" min="1" step="1" required value="${Number(config.limit)||1}">`),
    `<fieldset><legend>${esc(t("ui.triggerTimes"))}</legend>`,
    `<p class="hint">${esc(t("ui.triggerLimitHint"))}</p>`,
    ...Object.entries(EVENTS).map(([key,label])=>field(label,toggle(key,eventList.includes(key)))+
      `<p class="hint">${esc(t("ui.triggerHint."+key))}</p>`),
    '</fieldset>',
    field(t("ui.chooseExempt"),toggle("chooseExempt",choosesExemptions(config))),
    field(t("ui.askForSave"),toggle("askForSave",asksForSave(config))),
    field(t("ui.traits"),select("traits",[["",t("ui.noTraits")],["guardians",t("ui.guardiansTraits")],["woodland",t("ui.woodlandTraits")]],config.traits??config.preset??"")),
    `<details ${config.castDuration?"open":""}><summary>${esc(t("ui.duration"))}</summary>`,
    field(t("ui.overrideDuration"),toggle("overrideDuration",!!config.castDuration)),
    field(t("ui.durationValue"),numberField("durationValue",config.castDuration?.value??1)),
    field(t("ui.durationUnit"),select("durationUnit",[["round",t("ui.round")],["minute",t("ui.minute")],["hour",t("ui.hour")]],config.castDuration?.units??"minute")),
    field(t("ui.concentration"),toggle("concentration",config.castDuration?.concentration)),'</details>',
    `<details data-zone-template ${["fixed","template"].includes(config.anchor)?"open":""}><summary>${esc(t("ui.templateSummary"))}</summary>`,
    field(t("ui.showFixedTemplate"),toggle("showTemplate",config.showTemplate??(saved.mode!=="custom"))),
    field(t("ui.height"),numberField("height",config.height)),
    field(t("ui.placementRange"),numberField("placementRange",config.placementRange)),
    field(t("ui.moveRange"),numberField("moveRange",config.moveRange)),
    field(t("ui.moveMode"),select("moveMode",[["path",t("move.Path")],["end",t("move.End")]],config.moveMode??"path")),
    field(t("ui.moveAction"),toggle("moveAction",config.moveAction)),
    field(t("ui.includeSource"),toggle("includeSource",config.includeSource??config.anchor!=="fixed")),
    field(t("ui.attackKind"),select("attackKind",[["spell",t("ui.spell")],["weapon",t("ui.weapon")],["all",t("ui.all")]],config.attackKind??"spell")),
    field(t("ui.advantage"),toggle("attackAdvantage",config.attackAdvantage)),
    field(t("ui.hitDice"),`<input name="hitDice" value="${esc(config.hitDice)}" pattern="[1-9][0-9]?d(4|6|8|10|12|20)">`),
    field(t("ui.hitType"),select("hitType",Object.entries(CONFIG.DND5E.damageTypes).map(([key,v])=>[key,game.i18n.localize(v.label??v)]),config.hitType??"necrotic")),
    '</details>',
    `<p>${esc(t("ui.activityHint"))}</p>`,
    `<p class="hint">${esc(translationCredit())}</p>`
  ].join("");
  const data = await dialog().input({window:{title:t("ui.configureTitle", {item: item.name})},content:'<div style="max-height:65vh;overflow:auto">'+content+'</div>',
    render:(_event,app)=>{
      const button=app.element.querySelector("[data-zone-parse]"), form=button.form;
      const el=name=>form.elements.namedItem(name);
      const validate=()=>{
        const custom=el("mode").value==="custom";
        for(const key of Object.keys(EVENTS)) el(key).disabled=!custom;
        const fixed=el("anchor").value==="fixed";
        el("showTemplate").closest("label").hidden=!fixed;
        for(const key of ["moveRange","moveMode","moveAction"]) el(key).closest("label").hidden=fixed;
        const unresolved=custom && proposed.some(a=>a.type==="save" && a.damage.onSave===null &&
          [el("start").value,el("repeat").value].includes(a._id));
        const outcome=el("draftOnSave");
        outcome.closest("label").hidden=!unresolved;
        outcome.disabled=!unresolved;
        outcome.required=unresolved;
        for(const key of ["start","repeat","anchor","radius","limit"]) el(key).required=custom;
        el("end").setCustomValidity(custom && !Object.keys(EVENTS).some(k=>el(k).checked)?t("ui.needEvent"):"");
        el("durationValue").setCustomValidity(custom && el("overrideDuration").checked && !(Number(el("durationValue").value)>0)?t("ui.positiveDuration"):"");
      };
      form.addEventListener("input",validate);
      validate();
      button.addEventListener("click",async()=>{
        button.disabled=true;
        try {
          const input=await dialog().input({window:{title:t("ui.parse")},position:{width:520},
            content:field(t("ui.description"),`<textarea name="text" rows="12" required>${esc(plainDescription(item.system.description?.value))}</textarea>`),
            ok:{label:t("ui.draft")},rejectClose:false});
          if(!input || !String(input.text??"").trim()) return;
          const parsed=inferDescription(input.text), plan=planActivities(item,parsed,()=>foundry.utils.randomID());
          const chosenTrait=presetKey(item);
          const draft={mode:"custom",radius:"",anchor:"",limit:1,height:0,placementRange:0,moveRange:0,moveMode:"path",
            includeSource:true,attackKind:"spell",attackAdvantage:false,hitDice:"",hitType:"necrotic",
            traits:["guardians","woodland"].includes(chosenTrait)?chosenTrait:"",
            chooseExempt:saved.chooseExempt ?? (chosenTrait==="guardians" || el("chooseExempt").checked),
            askForSave:saved.askForSave ?? (chosenTrait==="woodland" || el("askForSave").checked),
            overrideDuration:!!parsed.duration,durationValue:parsed.duration?.value??1,
            durationUnit:parsed.duration?.units??"minute",concentration:!!parsed.duration?.concentration,...parsed.fields};
          proposed=plan.proposed;
          el("draftOnSave").value="";
          if(draft.anchor==="fixed" && saved.mode!=="custom") el("showTemplate").checked=true;
          for(const name of ["start","repeat"]) {
            const control=el(name);
            control.querySelectorAll("[data-proposed]").forEach(opt=>opt.remove());
            for(const a of proposed) {
              const opt=new Option(t("ui.newActivity", {name: a.name}),a._id);opt.dataset.proposed="";control.add(opt);
            }
            control.value=plan[name];
          }
          for(const [name,value] of Object.entries(draft)) {
            if(name==="events") continue;
            const input=el(name);
            if(input.type==="checkbox") input.checked=!!value;
            else input.value=String(value);
          }
          for(const key of Object.keys(EVENTS)) el(key).checked=draft.events.includes(key);
          form.querySelector("[data-zone-template]").open=["template","fixed"].includes(draft.anchor);
          el("overrideDuration").closest("details").open=!!parsed.duration;
          const review=form.querySelector("[data-zone-review]");
          const notes=[...parsed.notes];
          if(!plan.start || !plan.repeat) notes.push(t("ui.needActivity"));
          if(!parsed.duration) notes.push(t("ui.keepDuration"));
          if(plan.repeat && !proposed.some(a=>a._id===plan.repeat)) notes.push(t("ui.reuseActivity"));
          if(proposed.some(a=>a._id===plan.repeat)) {
            const {ability,damage,onSave}=parsed.effect;
            const abilityName=CONFIG.DND5E.abilities[ability]?.label;
            const damageName=CONFIG.DND5E.damageTypes[damage?.type]?.label;
            const details = [
              abilityName && t("ui.saveDetail", {ability: game.i18n.localize(abilityName)}),
              damage && t("ui.damageDetail", {dice: `${damage.number}d${damage.denomination}`, type: game.i18n.localize(damageName??damage.type)}),
              ability && (onSave==="half" ? t("ui.half") : onSave==="none" ? t("ui.none") : t("ui.chooseOutcome"))
            ].filter(Boolean).join(t("ui.detailSeparator"));
            notes.push(t("ui.newTrigger", {details}));
          }
          review.textContent=[t("ui.draftReady"),...notes].join("\n");
          review.hidden=false;
          validate();
        } finally {button.disabled=false;}
      });
    },ok:{label:t("ui.save")},rejectClose:false});
  if (!data) return;
  if (data.mode!=="custom") return item.setFlag(ID,"config",{mode:data.mode,chooseExempt:!!data.chooseExempt,
    askForSave:!!data.askForSave,moveMode:data.moveMode==="end"?"end":"path"});
  const events=Object.keys(EVENTS).filter(k=>data[k]);
  if(!["follow","fixed","template"].includes(data.anchor) || !events.length) return;
  const updates={};
  for(const id of new Set([data.start,data.repeat])) {
    const next=proposed.find(a=>a._id===id);
    if(next) {
      if(next.type==="save" && next.damage.onSave===null) {
        if(!["half","none","full"].includes(data.draftOnSave)) return ui.notifications.warn(t("ui.chooseOutcome"));
        next.damage.onSave=data.draftOnSave;
      }
      updates["system.activities."+id]=next;
    }
    else if(!item.system.activities.get(id)) return ui.notifications.warn(t("ui.missingActivity"));
  }
  updates[`flags.${ID}.config`]={mode:"custom",start:data.start,repeat:data.repeat,anchor:data.anchor,
    showTemplate:data.anchor==="fixed" && !!data.showTemplate,
    radius:Number(data.radius),limit:Number(data.limit),events,traits:data.traits??"",chooseExempt:!!data.chooseExempt,
    askForSave:!!data.askForSave,
    castDuration:data.overrideDuration?{value:String(data.durationValue),units:data.durationUnit,concentration:!!data.concentration}:null,
    height:Number(data.height),placementRange:Number(data.placementRange),includeSource:!!data.includeSource,
    moveRange:Number(data.moveRange),moveMode:data.moveMode==="end"?"end":"path",moveAction:!!data.moveAction,attackKind:data.attackKind,
    attackAdvantage:!!data.attackAdvantage,hitDice:String(data.hitDice??"").trim(),hitType:data.hitType};
  await item.update(updates);
}
export async function castChoices(config, source, item) {
  const result={exempt:[]};
  const guardians=(config.preset??config.traits)==="guardians";
  const choose=choosesExemptions(config);
  if (guardians || choose) {
    const alignment=String(source.actor.system.details?.alignment??"");
    const type=/evil|邪惡|邪恶|^[lnc]e$/i.test(alignment)?"necrotic":"radiant";
    let content=guardians ? field(t("ui.damageType"),`<select name="type">${option("radiant",t("ui.radiant"),type)}${option("necrotic",t("ui.necrotic"),type)}</select>`) : "";
    if(choose) {
      const memory=item?.getFlag(ID,"lastExempt");
      const remembered=new Set(memory && memory.itemUuid===item.uuid ? memory.targets : []);
      const names=new Map();
      for(const token of source.parent.tokens) {
        if(!token.actor || (!game.user.isGM && (token.hidden || !token.object?.isVisible))) continue;
        const key=creatureKey(token);
        if((config.anchor==="follow" || !config.includeSource) && key===creatureKey(source)) continue;
        if(key && !names.has(key)) names.set(key,token.name);
      }
      content+=`<fieldset><legend>${esc(t("ui.exclude"))}</legend><div style="max-height:45vh;overflow:auto">`+
        Array.from(names,([key,name])=>field(name,`<input type="checkbox" name="exclude" value="${esc(key)}" ${remembered.has(key)?"checked":""}>`)).join("")+'</div></fieldset>';
    }
    const choices=await dialog().prompt({window:{title:item?.name ?? t("ui.castGuardians")},content,rejectClose:false,ok:{label:t("ui.continueCast"),callback:(_e,b)=>{
      const form=new FormData(b.form);
      return {...(guardians?{type:form.get("type")}:{}),exempt:form.getAll("exclude")};
    }}});
    if (!choices) return null;
    Object.assign(result,choices);
  }
  if(config.anchor==="fixed" || config.anchor==="template") {
    let elevation=source.elevation;
    if(config.anchor==="template" || config.height>0) {
      const input=await dialog().input({window:{title:t("ui.place")},content:field(
        t("ui.elevation", {unit: source.parent.grid.units}),`<input type="number" name="elevation" step="any" required value="${Number(elevation)||0}">`),
        ok:{label:t("ui.choosePoint")},rejectClose:false});
      if(!input) return null;
      elevation=Number(input.elevation);
    }
    result.point=await choosePoint(source.parent,elevation,source,config);
    if(!result.point) return null;
    if(config.height>0) result.point.height=config.height;
  }
  return result;
}
export async function confirmZoneSave(zone,source,target) {
  let recipient = game.users.activeGM;
  if (game.settings.get(ID, "woodlandSaveController") === "player") {
    const isPlayerOwner = user => user?.active && !user.isGM && source.actor.testUserPermission(user, "OWNER");
    const caster = game.users.get(zone.userId);
    recipient = isPlayerOwner(caster) ? caster : game.users.find(isPlayerOwner) ?? recipient;
  }
  if (!recipient) return false;
  const save=source.actor.items?.get(zone.itemId)?.system.activities.get(zone.repeat)?.save;
  const abilities=Array.from(save?.ability ?? []);
  const ability=PRESETS[zone.preset] ? (PRESETS[zone.preset].save ?? "wis") : (abilities.length===1 ? abilities[0] : undefined);
  const message = {name:zone.name,source:source.name,target:target.name,ability};
  return (await (recipient.isSelf ? showSavePrompt(message) : recipient.query(saveQuery,message))) === true;
}
