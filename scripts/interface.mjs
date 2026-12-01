import { ID, PRESETS, EVENTS, body, within, configFor, creatureKey, feetPerUnit, presetKey } from "./rules.mjs";
import {inferDescription,plainDescription,planActivities} from "./description.mjs";

export const esc = value => String(value ?? "").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const option = (value,label,chosen) => `<option value="${esc(value)}" ${value===chosen?"selected":""}>${esc(label)}</option>`;
const field = (label,input) => `<label class="form-group"><span>${label}</span>${input}</label>`;
const dialog = () => foundry.applications.api.DialogV2;
export function setupInterface(onChange) {
  for (const [key, preset] of Object.entries(PRESETS)) game.settings.register(ID,key,{
    name: `自動結算 · ${preset.name}${key==="rain"?"":"（2024）"}`, scope:"world", config:true, type:Boolean, default:true, onChange
  });
  game.settings.register(ID, "woodlandSaveController", {
    name: "咒喚林地精群｜豁免詢問對象",
    hint: "選擇由誰決定是否要求目標豁免。玩家模式下，若施法角色的擁有者都不在線，由 DM 決定。",
    scope: "world", config: true, restricted: true, type: String,
    choices: {gm: "DM 控管", player: "玩家選擇"}, default: "gm"
  });
  Hooks.on("getHeaderControlsApplicationV2",(sheet,controls)=>{
    if (!game.user.isGM || sheet.document?.documentName!=="Item" || !sheet.document.system.activities) return;
    controls.push({action:"configureSpellZone",label:"持續範圍設定",icon:"fa-solid fa-circle-nodes",onClick:()=>configure(sheet.document)});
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
  const activitySelect = (name,value)=>select(name,[["","請選擇活動"],...acts.map(a=>[a.id,a.name])],value??acts[0]?.id);
  const eventList = config.events ?? ["sweep","enter","end"];
  const numberField=(name,value)=>`<input type="number" name="${name}" min="0" step="any" value="${Number(value)||0}">`;
  const toggle=(name,value)=>`<input type="checkbox" name="${name}" ${value?"checked":""}>`;
  const content = [
    '<button type="button" data-zone-parse><i class="fa-solid fa-wand-magic-sparkles"></i> 從法術描述自動建立</button>',
    '<div data-zone-review role="status" style="white-space:pre-line" hidden></div>',
    field("使用方式",select("mode",[["auto","使用內建預設"],["custom","使用自訂設定"],["off","此物品停用"]],saved.mode??"auto")),
    field("啟動範圍的活動",activitySelect("start",config.start)),
    field("觸發時執行的活動",activitySelect("repeat",config.repeat)),
    field("範圍中心",select("anchor",[["","請選擇範圍中心"],["follow","跟隨來源 Token"],["fixed","施放時點選固定位置"],["template","可移動模板"]],config.anchor??"follow")),
    field("半徑（呎）",`<input type="number" name="radius" min="0.1" step="any" required value="${Number(config.radius)||10}">`),
    field("每名生物每回合的觸發上限",`<input type="number" name="limit" min="1" step="1" required value="${Number(config.limit)||1}">`),
    ...Object.entries(EVENTS).map(([k,label])=>field(label,`<input type="checkbox" name="${k}" ${eventList.includes(k)?"checked":""}>`)),
    field("特殊規則",select("traits",[["","一般範圍"],["guardians","靈體守衛的豁免名單與減速"],["woodland","林地精群的視線與豁免詢問"]],config.traits??config.preset??"")),
    '<details '+(config.castDuration?"open":"")+'><summary>範圍持續時間</summary>',
    field("覆寫啟動活動的持續時間",toggle("overrideDuration",!!config.castDuration)),
    field("時長",numberField("durationValue",config.castDuration?.value??1)),
    field("時間單位",select("durationUnit",[["round","輪"],["minute","分鐘"],["hour","小時"]],config.castDuration?.units??"minute")),
    field("需要專注",toggle("concentration",config.castDuration?.concentration)),'</details>',
    '<details data-zone-template '+(["fixed","template"].includes(config.anchor)?"open":"")+'><summary>固定區域與可移動模板設定（距離單位為呎）</summary>',
    field("圓柱高度（0 為球形）",numberField("height",config.height)),
    field("初始施放距離（0 為不限）",numberField("placementRange",config.placementRange)),
    field("單次移動上限（0 為不限）",numberField("moveRange",config.moveRange)),
    field("模板移動的預設判定",select("moveMode",[["path","沿路所有目標"],["end","只對終點目標"]],config.moveMode??"path")),
    field("限後續自己的回合，移動使用一個動作",toggle("moveAction",config.moveAction)),
    field("範圍也影響施放者",toggle("includeSource",config.includeSource??config.anchor!=="fixed")),
    field("區內攻擊加成適用於",select("attackKind",[["spell","施放者的法術攻擊"],["weapon","施放者的武器攻擊"],["all","施放者的所有攻擊"]],config.attackKind??"spell")),
    field("對區內目標的攻擊具有優勢",toggle("attackAdvantage",config.attackAdvantage)),
    field("命中額外傷害（如 1d6，可留空）",`<input name="hitDice" value="${esc(config.hitDice)}" pattern="[1-9][0-9]?d(4|6|8|10|12|20)">`),
    field("額外傷害類型",select("hitType",Object.entries(CONFIG.DND5E.damageTypes).map(([key,v])=>[key,game.i18n.localize(v.label??v)]),config.hitType??"necrotic")),
    '</details>',
    '<p>啟動活動處理原本的消耗與持續時間。觸發活動使用相同施法環階，略過資源與動作消耗。</p>'
  ].join("");
  const data = await dialog().input({window:{title:`持續範圍設定 · ${item.name}`},content:'<div style="max-height:65vh;overflow:auto">'+content+'</div>',
    render:(_event,app)=>{
      const button=app.element.querySelector("[data-zone-parse]"), form=button.form;
      const el=name=>form.elements.namedItem(name);
      const validate=()=>{
        const custom=el("mode").value==="custom";
        for(const key of ["start","repeat","anchor","radius","limit"]) el(key).required=custom;
        el("end").setCustomValidity(custom && !Object.keys(EVENTS).some(k=>el(k).checked)?"請勾選至少一個觸發時機。":"");
        el("durationValue").setCustomValidity(custom && el("overrideDuration").checked && !(Number(el("durationValue").value)>0)?"持續時間必須大於 0。":"");
      };
      form.addEventListener("input",validate);
      validate();
      button.addEventListener("click",async()=>{
        button.disabled=true;
        try {
          const input=await dialog().input({window:{title:"從法術描述自動建立"},position:{width:520},
            content:field("法術或能力描述",`<textarea name="text" rows="12" required>${esc(plainDescription(item.system.description?.value))}</textarea>`),
            ok:{label:"判讀並填入草稿"},rejectClose:false});
          if(!input || !String(input.text??"").trim()) return;
          const parsed=inferDescription(input.text), plan=planActivities(item,parsed,()=>foundry.utils.randomID());
          const chosenTrait=presetKey(item);
          const draft={mode:"custom",radius:"",anchor:"",limit:1,height:0,placementRange:0,moveRange:0,moveMode:"path",
            includeSource:true,attackKind:"spell",attackAdvantage:false,hitDice:"",hitType:"necrotic",
            traits:["guardians","woodland"].includes(chosenTrait)?chosenTrait:"",
            overrideDuration:!!parsed.duration,durationValue:parsed.duration?.value??1,
            durationUnit:parsed.duration?.units??"minute",concentration:!!parsed.duration?.concentration,...parsed.fields};
          proposed=plan.proposed;
          for(const name of ["start","repeat"]) {
            const control=el(name);
            control.querySelectorAll("[data-proposed]").forEach(opt=>opt.remove());
            for(const a of proposed) {
              const opt=new Option("新增 · "+a.name,a._id);opt.dataset.proposed="";control.add(opt);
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
          if(!plan.start || !plan.repeat) notes.push("請選擇要綁定的活動。缺少對應活動時可先在物品上新增。");
          if(!parsed.duration) notes.push("持續時間沿用啟動活動，可在下方覆寫。");
          if(plan.repeat && !proposed.some(a=>a._id===plan.repeat)) notes.push("觸發時沿用所選活動的豁免、傷害與附帶效果。");
          if(proposed.some(a=>a._id===plan.repeat)) {
            const {ability,damage,onSave}=parsed.effect;
            const abilityName=CONFIG.DND5E.abilities[ability]?.label;
            const damageName=CONFIG.DND5E.damageTypes[damage?.type]?.label;
            notes.push("新觸發活動："+[abilityName && game.i18n.localize(abilityName)+"豁免",damage && `${damage.number}d${damage.denomination} ${game.i18n.localize(damageName??damage.type)}`,
              ability && (onSave==="half"?"成功半傷":"成功無傷")].filter(Boolean).join("，")+"。");
          }
          review.textContent=["草稿已填入。可直接修改下方欄位，按「儲存」才會更新物品。",...notes].join("\n");
          review.hidden=false;
          validate();
        } finally {button.disabled=false;}
      });
    },ok:{label:"儲存"},rejectClose:false});
  if (!data) return;
  if (data.mode!=="custom") return item.setFlag(ID,"config",{mode:data.mode,moveMode:data.moveMode==="end"?"end":"path"});
  const events=Object.keys(EVENTS).filter(k=>data[k]);
  if(!["follow","fixed","template"].includes(data.anchor) || !events.length) return;
  const updates={};
  for(const id of new Set([data.start,data.repeat])) {
    const next=proposed.find(a=>a._id===id);
    if(next) updates["system.activities."+id]=next;
    else if(!item.system.activities.get(id)) return ui.notifications.warn("所選活動已不存在，請重新選擇。");
  }
  updates[`flags.${ID}.config`]={mode:"custom",start:data.start,repeat:data.repeat,anchor:data.anchor,
    radius:Number(data.radius),limit:Number(data.limit),events,traits:data.traits??"",
    castDuration:data.overrideDuration?{value:String(data.durationValue),units:data.durationUnit,concentration:!!data.concentration}:null,
    height:Number(data.height),placementRange:Number(data.placementRange),includeSource:!!data.includeSource,
    moveRange:Number(data.moveRange),moveMode:data.moveMode==="end"?"end":"path",moveAction:!!data.moveAction,attackKind:data.attackKind,
    attackAdvantage:!!data.attackAdvantage,hitDice:String(data.hitDice??"").trim(),hitType:data.hitType};
  await item.update(updates);
}
export function choosePoint(scene,elevation,source,config={}) {
  ui.notifications.info(config.pickMessage??"請在地圖點選範圍中心，按 Esc 取消。");
  return new Promise(resolve=>{
    const board=canvas.app.canvas ?? canvas.app.view;
    function finish(value) {
      board.removeEventListener("pointerdown",pick,true);
      window.removeEventListener("keydown",cancel,true);
      Hooks.off("canvasTearDown",hook);
      resolve(value);
    }
    function cancel(e) { if(e.key==="Escape") {e.preventDefault();e.stopImmediatePropagation();finish(null);} }
    function pick(e) {
      if(e.button!==0) return;
      e.preventDefault();e.stopImmediatePropagation();
      const rect=board.getBoundingClientRect(), screen=canvas.app.screen;
      const point=canvas.stage.toLocal({x:(e.clientX-rect.left)*screen.width/rect.width,y:(e.clientY-rect.top)*screen.height/rect.height});
      const scale=scene.grid.distance * feetPerUnit(scene) / scene.grid.size;
      const center={x:point.x*scale,y:point.y*scale,z:elevation*feetPerUnit(scene),rx:0,ry:0};
      if(config.placementRange && !within(body(source),center,config.placementRange)) {
        ui.notifications.warn(`請選擇距施放者 ${config.placementRange} 呎內的位置。`);return;
      }
      finish(center);
    }
    const hook=Hooks.once("canvasTearDown",()=>finish(null));
    board.addEventListener("pointerdown",pick,true);
    window.addEventListener("keydown",cancel,true);
  });
}
export async function castChoices(config, source) {
  const result={exempt:[]};
  if ((config.preset??config.traits)==="guardians") {
    const tokens=source.parent.tokens.filter(t=>t.id!==source.id && t.actor && (game.user.isGM || (!t.hidden && t.object?.isVisible)));
    const alignment=String(source.actor.system.details?.alignment??"");
    const type=/evil|邪惡|邪恶|^[lnc]e$/i.test(alignment)?"necrotic":"radiant";
    const content=field("傷害類型",`<select name="type">${option("radiant","光耀",type)}${option("necrotic","黯蝕",type)}</select>`)+
      '<fieldset><legend>指定不受影響的生物</legend><div style="max-height:45vh;overflow:auto">'+
      tokens.map(t=>field(esc(t.name),`<input type="checkbox" name="exclude" value="${esc(creatureKey(t))}">`)).join("")+'</div></fieldset>';
    const choices=await dialog().prompt({window:{title:"施放靈體守衛"},content,rejectClose:false,ok:{label:"繼續施法",callback:(_e,b)=>{
      const form=new FormData(b.form);return {type:form.get("type"),exempt:form.getAll("exclude")};
    }}});
    if (!choices) return null;
    Object.assign(result,choices);
  }
  if(config.anchor==="fixed" || config.anchor==="template") {
    let elevation=source.elevation;
    if(config.anchor==="template" || config.height>0) {
      const input=await dialog().input({window:{title:"放置範圍模板"},content:field(
        `模板底部標高（${esc(source.parent.grid.units)}）`,`<input type="number" name="elevation" step="any" required value="${Number(elevation)||0}">`),
        ok:{label:"選擇地圖位置"},rejectClose:false});
      if(!input) return null;
      elevation=Number(input.elevation);
    }
    result.point=await choosePoint(source.parent,elevation,source,config);
    if(!result.point) return null;
    if(config.height>0) result.point.height=config.height;
  }
  return result;
}
export async function confirmWoodlandSave(zone,source,target) {
  let recipient = game.users.activeGM;
  if (game.settings.get(ID, "woodlandSaveController") === "player") {
    const isPlayerOwner = user => user?.active && !user.isGM && source.actor.testUserPermission(user, "OWNER");
    const caster = game.users.get(zone.userId);
    recipient = isPlayerOwner(caster) ? caster : game.users.find(isPlayerOwner) ?? recipient;
  }
  if (!recipient) return false;
  return (await dialog().query(recipient,"confirm",{window:{title:zone.name},content:`<p>${esc(source.name)} 要求 ${esc(target.name)} 進行感知豁免嗎？</p>`,defaultYes:false,rejectClose:false})) === true;
}
