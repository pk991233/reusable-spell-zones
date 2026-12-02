import {ID,feetPerUnit,turnKey} from "./rules.mjs";
import {choosePoint,createPreview,movePreview} from "./placement.mjs";
import {esc} from "./interface.mjs";
import {position,templatePoint,moveError} from "./templates.mjs";

const dialog=()=>foundry.applications.api.DialogV2;
const length=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z);
const display=n=>Number(n.toFixed(2));

// Foundry stores template coordinates in whole pixels. Round toward the origin
// when nearest-pixel rounding would put the destination beyond the chosen distance.
export function destination(from,point,feet,feetPerPixel) {
  const dx=point.x-from.x,dy=point.y-from.y,span=Math.hypot(dx,dy);
  if(!span || !(feet>0)) return {...from};
  const ratio=Math.min(1,feet/(span*feetPerPixel)),x=dx*ratio,y=dy*ratio;
  const round=Math.hypot(Math.round(x),Math.round(y))*feetPerPixel<=feet+1e-7 ? Math.round : Math.trunc;
  return {x:from.x+round(x),y:from.y+round(y),elevation:from.elevation};
}

async function chooseTemplate(rows) {
  if(rows.length===1) return rows[0];
  if(!rows.length) {ui.notifications.info("目前場景沒有可由你移動的持續範圍模板。");return;}
  const choices=rows.map(({template,source,zone})=>
    `<option value="${esc(template.id)}">${esc(zone.name)} · ${esc(source.name??source.actor.name)} （${template.x}, ${template.y}）</option>`);
  const data=await dialog().input({window:{title:"選擇要移動的模板"},content:
    `<label class="form-group">模板<select name="template">${choices.join("")}</select></label>`,ok:{label:"選擇目的地"},rejectClose:false});
  return rows.find(row=>row.template.id===data?.template);
}

async function moveTemplate({sceneZones,currentCombat,moveCandidates}) {
  const scene=canvas.scene;
  if(!scene || !game.users.activeGM) return ui.notifications.warn("移動模板需要一位 GM 在線。");
  const rows=sceneZones(scene).filter(row=>row.template && (game.user.isGM ||
    (row.template.testUserPermission(game.user,"OWNER") && !row.template.hidden)));
  const row=await chooseTemplate(rows);
  if(!row) return;
  const {template,zone}=row, from=position(template);
  const revision=template.getFlag(ID,"moveRevision")??0, combat=currentCombat(scene);
  const turn=combat?turnKey(combat,combat.current):null;
  const error=moveError(template,row,from,from,combat);
  if(error) return ui.notifications.warn(error);
  const scale=scene.grid.distance*feetPerUnit(scene)/scene.grid.size;
  const project=point=>destination(from,point,zone.moveRange>0?zone.moveRange:Infinity,scale);
  const preview=createPreview(scene,from.elevation,zone,from);
  try {
    await preview.draw();
    const endpoint=await choosePoint(scene,from.elevation,null,{radius:zone.radius,
      pickMessage:"拖曳後放開，或點選目的地。放開左鍵後確認距離與目標，Esc 取消。"},
      {template,from,preview,project});
    if(!endpoint || preview.destroyed || canvas.scene!==scene) return;
    const plan=await reviewMove(row,{from,endpoint,scale,turn,preview},moveCandidates);
    if(!plan || preview.destroyed || canvas.scene!==scene || !scene.templates.has(template.id)) return;
    await template.update(plan.to,{zonePlan:{from,revision,turn,mode:plan.mode,selection:plan.selection}});
  } finally {
    if(!preview.destroyed) preview.destroy({children:true});
  }
}

async function reviewMove(row,{from,endpoint,scale,turn,preview},moveCandidates) {
  const {template,zone}=row;
  const origin=templatePoint(template,zone,from);
  const max=length(origin,templatePoint(template,zone,endpoint));
  const inputMax=Math.ceil(max*100-1e-9)/100;
  const excluded=new Set();
  let to, listed=[];
  const content=`<p>${esc(zone.name)} · 單次移動上限 ${zone.moveRange>0?zone.moveRange+" 呎":"不限"}${turn&&zone.moveAction?" · 使用一個動作":""}</p>
    <label class="form-group">本次移動距離（呎）<input name="distance" type="number" min="0" step="any" max="${inputMax}" value="${inputMax}"></label>
    <label class="form-group">本次判定模式<select name="mode"><option value="path">沿路所有目標</option><option value="end"${zone.moveMode==="end"?" selected":""}>只對終點目標</option></select></label>
    <fieldset><legend>本次結算目標</legend><div data-zone-list style="max-height:32vh;overflow:auto"></div></fieldset>
    <p data-zone-distance role="status"></p>`;
  let review;
  const destroyed=Hooks.on("destroyMeasuredTemplate",object=>{if(object===preview) review?.close();});
  try {
    return await dialog().prompt({window:{title:"移動模板"},position:{width:420},content,rejectClose:false,
      render:(_event,app)=>{
        review=app;
        if(preview.destroyed) {app.close();return;}
        const form=app.element.querySelector("form"), distance=form.elements.namedItem("distance"), mode=form.elements.namedItem("mode");
        const list=form.querySelector("[data-zone-list]"), status=form.querySelector("[data-zone-distance]");
        function refresh() {
          const feet=distance.valueAsNumber;
          const valid=Number.isFinite(feet) && feet>0 && feet<=inputMax;
          to=valid ? destination(from,endpoint,feet,scale) : from;
          if(valid && feet===inputMax) to=endpoint;
          movePreview(preview,to);
          const end=templatePoint(template,zone,to),actual=length(origin,end);
          distance.setCustomValidity(valid && actual>0?"":"請輸入可讓模板移動至少一個像素、且在上限內的距離。");
          listed=actual?moveCandidates(row,origin,end,turn,mode.value).filter(t=>game.user.isGM || (!t.hidden && t.object?.isVisible)):[];
          list.replaceChildren();
          for(const t of listed) {
            const label=document.createElement("label"), check=document.createElement("input");
            label.className="form-group";check.type="checkbox";check.checked=!excluded.has(t.id);check.value=t.id;
            check.addEventListener("change",()=>check.checked?excluded.delete(t.id):excluded.add(t.id));
            label.append(check,document.createTextNode(t.name));list.append(label);
          }
          if(!listed.length) list.textContent=turn?"沒有符合觸發條件的目標。":"目前在戰鬥外，這次只移動模板。";
          status.textContent=`實際移動 ${display(actual)} 呎。取消勾選的生物會略過本次結算。`;
        }
        distance.addEventListener("input",refresh);mode.addEventListener("change",refresh);refresh();
      },
      ok:{label:"確認移動",callback:(_event,button)=>({to,mode:button.form.elements.namedItem("mode").value,
        selection:listed.filter(t=>!excluded.has(t.id)).map(t=>t.id)})}});
  } finally {
    Hooks.off("destroyMeasuredTemplate",destroyed);
  }
}

export function installMoveControl(callbacks) {
  let picking=false;
  Hooks.on("getSceneControlButtons",controls=>{
    if(!controls.templates) return;
    controls.templates.tools.moveSpellZone={name:"moveSpellZone",title:"移動模板",icon:"fa-solid fa-arrows-up-down-left-right",
      order:Object.keys(controls.templates.tools).length,button:true,onChange:async()=>{
        if(picking) return;
        picking=true;
        try {await moveTemplate(callbacks);}
        finally {picking=false;}
      }};
  });
}
