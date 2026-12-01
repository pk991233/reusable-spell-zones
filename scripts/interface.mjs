import { ID, PRESETS, EVENTS, configFor, creatureKey, feetPerUnit } from "./rules.mjs";

export const esc = value => String(value ?? "").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const option = (value,label,chosen) => `<option value="${esc(value)}" ${value===chosen?"selected":""}>${esc(label)}</option>`;
const field = (label,input) => `<label class="form-group"><span>${label}</span>${input}</label>`;
const dialog = () => foundry.applications.api.DialogV2;
export function setupInterface(onChange) {
  for (const [key, preset] of Object.entries(PRESETS)) game.settings.register(ID,key,{
    name: `自動結算 · ${preset.name}（2024）`, scope:"world", config:true, type:Boolean, default:true, onChange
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
export async function configure(item) {
  const saved = item.getFlag(ID,"config") ?? {};
  const config = configFor(item) ?? saved;
  const acts = item.system.activities.contents;
  const select = (name,choices,value)=> `<select name="${name}">${choices.map(([id,label])=>option(id,label,value)).join("")}</select>`;
  const activitySelect = (name,value)=>select(name,acts.map(a=>[a.id,a.name]),value);
  const eventList = config.events ?? Object.keys(EVENTS);
  const content = [
    field("使用方式",select("mode",[["auto","使用內建預設"],["custom","使用自訂設定"],["off","此物品停用"]],saved.mode??"auto")),
    field("啟動範圍的活動",activitySelect("start",config.start)),
    field("觸發時執行的活動",activitySelect("repeat",config.repeat)),
    field("範圍中心",select("anchor",[["follow","跟隨來源 Token"],["fixed","施放時點選固定位置"]],config.anchor)),
    field("半徑（呎）",`<input type="number" name="radius" min="0.1" step="any" required value="${Number(config.radius)||10}">`),
    field("每名生物每回合的觸發上限",`<input type="number" name="limit" min="1" step="1" required value="${Number(config.limit)||1}">`),
    ...Object.entries(EVENTS).map(([k,label])=>field(label,`<input type="checkbox" name="${k}" ${eventList.includes(k)?"checked":""}>`)),
    '<p>啟動活動處理原本的消耗與持續時間。觸發活動使用相同施法環階，略過資源與動作消耗。</p>'
  ].join("");
  const data = await dialog().input({window:{title:`持續範圍設定 · ${item.name}`},content,ok:{label:"儲存"},rejectClose:false});
  if (!data) return;
  if (data.mode!=="custom") return item.setFlag(ID,"config",{mode:data.mode});
  const events=Object.keys(EVENTS).filter(k=>data[k]);
  if (!events.length || !acts.some(a=>a.id===data.start) || !acts.some(a=>a.id===data.repeat)) return ui.notifications.warn("請選擇兩個活動欄位與至少一種觸發時機。");
  await item.setFlag(ID,"config",{mode:"custom",start:data.start,repeat:data.repeat,anchor:data.anchor,
    radius:Number(data.radius),limit:Number(data.limit),events});
}
export function choosePoint(scene,elevation) {
  ui.notifications.info("請在地圖點選範圍中心，按 Esc 取消。");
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
      finish({x:point.x*scale,y:point.y*scale,z:elevation*feetPerUnit(scene),rx:0,ry:0});
    }
    const hook=Hooks.once("canvasTearDown",()=>finish(null));
    board.addEventListener("pointerdown",pick,true);
    window.addEventListener("keydown",cancel,true);
  });
}
export async function castChoices(config, source) {
  const result={exempt:[]};
  if (config.preset==="guardians") {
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
  if(config.anchor==="fixed") {
    result.point=await choosePoint(source.parent,source.elevation);
    if(!result.point) return null;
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
