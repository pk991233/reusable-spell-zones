import {ID,feetPerUnit,routeLength,turnKey} from "./rules.mjs";
import {choosePoint,createPreview,movePreview,snapTemplatePoint} from "./placement.mjs";
import {esc} from "./interface.mjs";
import {position,templatePoint,templateRow,moveError} from "./templates.mjs";
import {createMovementRuler} from "./movement-ruler.mjs";

const dialog=()=>foundry.applications.api.DialogV2;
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

export function movementDestination(from,point,feet,scale,free=false) {
  const grid=canvas.grid;
  if(free || grid.isGridless) return destination(from,point,feet,scale);
  const dx=point.x-from.x,dy=point.y-from.y,distance=Math.hypot(dx,dy)*scale;
  if(!distance || !(feet>0)) return {...from};
  const ratio=Math.min(1,feet/distance);
  const aim={x:from.x+dx*ratio,y:from.y+dy*ratio};
  const reachable=p=>Math.hypot(p.x-from.x,p.y-from.y)*scale<=feet+1e-7;
  const snapped=snapTemplatePoint(aim);
  if(reachable(snapped)) return {...from,...snapped};

  // The closest snap can be just beyond the movement budget. Check the native
  // snap sites of the boundary cell and its neighbors for the closest legal one.
  let best=from,bestDistance=Infinity;
  function consider(p) {
    const candidate=snapTemplatePoint(p);
    const d=Math.hypot(candidate.x-aim.x,candidate.y-aim.y);
    if(d<bestDistance && reachable(candidate)) {best=candidate;bestDistance=d;}
  }
  const cell=grid.getOffset(aim);
  for(const offset of [cell,...grid.getAdjacentOffsets(cell)]) {
    consider(grid.getCenterPoint(offset));
    const vertices=grid.getVertices(offset);
    for(const [i,v] of vertices.entries()) {
      const next=vertices[(i+1)%vertices.length];
      consider(v);
      consider({x:(v.x+next.x)/2,y:(v.y+next.y)/2});
    }
  }
  return {...from,x:best.x,y:best.y};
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

export function trimRoute(points,feet,scale) {
  const route=[points[0]];
  let remaining=feet;
  for(const point of points.slice(1)) {
    const last=route.at(-1),distance=Math.hypot(point.x-last.x,point.y-last.y)*scale;
    if(distance<=remaining+1e-7) {
      route.push(point);
      remaining-=distance;
      continue;
    }
    const end=movementDestination(last,point,remaining,scale,point.free);
    if(end.x!==last.x || end.y!==last.y) route.push({...end,free:point.free});
    break;
  }
  return route;
}

function moveState(row,currentCombat) {
  const {template,zone}=row,scene=template.parent,combat=currentCombat(scene);
  return {from:position(template),revision:template.getFlag(ID,"moveRevision")??0,
    turn:combat?turnKey(combat,combat.current):null,scale:scene.grid.distance*feetPerUnit(scene)/scene.grid.size,
    budget:zone.moveRange>0?zone.moveRange:Infinity};
}

async function moveTemplate({sceneZones,currentCombat,moveCandidates},drag) {
  const scene=canvas.scene;
  if(!scene || !game.users.activeGM) return ui.notifications.warn("移動模板需要一位 GM 在線。");
  const rows=sceneZones(scene).filter(row=>row.template && (game.user.isGM ||
    (row.template.testUserPermission(game.user,"OWNER") && !row.template.hidden)));
  const row=drag?rows.find(r=>r.template===drag.template):await chooseTemplate(rows);
  if(!row) return;
  const {template,zone}=row;
  const state=drag?.state??moveState(row,currentCombat);
  const {from,revision,turn,scale,budget}=state;
  function current() {
    const now=moveState(row,currentCombat);
    return canvas.scene===scene && scene.templates.has(template.id) && now.turn===turn && now.revision===revision &&
      from.x===template.x && from.y===template.y && from.elevation===template.elevation;
  }
  const error=moveError(template,row,from,from,currentCombat(scene));
  if(error) return ui.notifications.warn(error);
  const preview=createPreview(scene,from.elevation,zone,from);
  const ruler=createMovementRuler(scale);
  const excluded=new Set();
  let points=[from], mode=zone.moveMode??"path", pick=drag?.pick;
  try {
    await preview.draw();
    while(current() && !preview.destroyed) {
      const last=points.at(-1),remaining=budget-routeLength(points)*scale;
      const measure=p=>ruler.show([...points,p]);
      if(!pick) {
        ruler.show(points);
        pick=await choosePoint(scene,from.elevation,null,{radius:zone.radius,
          pickMessage:"點選下一個位置，或拖曳後放開。Shift 自由定位，Esc 取消整次移動。"},
          {template,from:last,preview,measure,continuing:points.length>1,
            project:(p,free)=>movementDestination(last,p,remaining,scale,free)});
      }
      if(!pick || preview.destroyed || !current()) break;
      points.push({...pick.endpoint,free:pick.free});
      const plan=await reviewMove(row,{points,scale,turn,preview,ruler,budget,mode,excluded},moveCandidates);
      if(!plan || preview.destroyed) return;
      if(!current()) break;
      points=plan.points;mode=plan.mode;
      if(plan.action==="waypoint") {pick=null;continue;}
      // A closed path is a real move even when the document coordinates do not change.
      await template.setFlag(ID,"moveRequest",{id:foundry.utils.randomID(),from,revision,turn,mode,
        via:points.slice(1,-1).map(position),to:position(points.at(-1)),selection:plan.selection});
      return;
    }
    if(!current()) ui.notifications.warn("模板或回合已變更，請重新選擇移動。");
  } finally {
    ruler.destroy();
    if(!preview.destroyed) preview.destroy({children:true});
  }
}

async function reviewMove(row,{points,scale,turn,preview,ruler,budget,mode:initialMode,excluded},moveCandidates) {
  const {template,zone}=row;
  const max=routeLength(points)*scale;
  const inputMax=Math.ceil(max*100-1e-9)/100;
  let route=points,listed=[];
  const content=`<p>${esc(zone.name)} · 單次移動上限 ${zone.moveRange>0?zone.moveRange+" 呎":"不限"}${turn&&zone.moveAction?" · 使用一個動作":""}</p>
    <label class="form-group">本次移動距離（呎）<input name="distance" type="number" min="0" step="any" max="${inputMax}" value="${inputMax}"></label>
    <label class="form-group">本次判定模式<select name="mode"><option value="path">沿路所有目標</option><option value="end"${initialMode==="end"?" selected":""}>只對終點目標</option></select></label>
    <fieldset><legend>本次結算目標</legend><div data-zone-list style="max-height:32vh;overflow:auto"></div></fieldset>
    <p data-zone-distance role="status"></p>`;
  let review;
  const destroyed=Hooks.on("destroyMeasuredTemplate",object=>{if(object===preview) review?.close();});
  try {
    const result=action=>(_event,button)=>({action,points:route,mode:button.form.elements.namedItem("mode").value,
      selection:listed.filter(t=>!excluded.has(t.id)).map(t=>t.id)});
    return await dialog().wait({window:{title:"移動模板"},position:{width:450},content,rejectClose:false,
      render:(_event,app)=>{
        review=app;
        if(preview.destroyed) {app.close();return;}
        const form=app.element.querySelector("form"), distance=form.elements.namedItem("distance"), mode=form.elements.namedItem("mode");
        const list=form.querySelector("[data-zone-list]"), status=form.querySelector("[data-zone-distance]");
        function refresh() {
          const feet=distance.valueAsNumber;
          const valid=Number.isFinite(feet) && feet>0 && feet<=inputMax;
          route=valid?trimRoute(points,feet,scale):[points[0]];
          movePreview(preview,route.at(-1));
          ruler.show(route);
          const actual=routeLength(route)*scale,remaining=budget-actual;
          distance.setCustomValidity(valid && actual>0?"":"請輸入能讓模板抵達下一個位置、且在上限內的距離。");
          listed=actual?moveCandidates(row,route.map(p=>templatePoint(template,zone,p)),turn,mode.value).filter(t=>game.user.isGM || (!t.hidden && t.object?.isVisible)):[];
          list.replaceChildren();
          for(const t of listed) {
            const label=document.createElement("label"), check=document.createElement("input");
            label.className="form-group";check.type="checkbox";check.checked=!excluded.has(t.id);check.value=t.id;
            check.addEventListener("change",()=>check.checked?excluded.delete(t.id):excluded.add(t.id));
            label.append(check,document.createTextNode(t.name));list.append(label);
          }
          if(!listed.length) list.textContent=turn?"沒有符合觸發條件的目標。":"目前在戰鬥外，這次只移動模板。";
          const add=form.querySelector('button[data-action="waypoint"]');
          add.disabled=!valid || !actual || remaining<scale-1e-7;
          status.textContent=`累計 ${display(actual)} 呎${Number.isFinite(budget)?`，剩餘 ${display(Math.max(0,remaining))} 呎`:"，移動距離不限"}。${add.disabled?"可在此停下。":"停在這裡，或增加停靠點後繼續選位置。"}`;
        }
        distance.addEventListener("input",refresh);mode.addEventListener("change",refresh);refresh();
      },
      buttons:[{action:"stop",label:"停在這裡並確認移動",icon:"fa-solid fa-check",default:true,callback:result("stop")},
        {action:"waypoint",label:"增加停靠點",icon:"fa-solid fa-route",callback:result("waypoint")}]});
  } finally {
    Hooks.off("destroyMeasuredTemplate",destroyed);
  }
}

export function installMoveControl(callbacks) {
  let picking=false;
  async function start(drag) {
    if(picking) return;
    picking=true;
    try {await moveTemplate(callbacks,drag);}
    finally {picking=false;}
  }
  Hooks.on("getSceneControlButtons",controls=>{
    if(!controls.templates) return;
    controls.templates.tools.moveSpellZone={name:"moveSpellZone",title:"移動模板",icon:"fa-solid fa-arrows-up-down-left-right",
      order:Object.keys(controls.templates.tools).length,button:true,onChange:()=>start()};
  });
  Hooks.once("ready",()=>installDragPlanner(callbacks.currentCombat,start));
}

// Keep Foundry's native drag, pan and cancellation. For managed templates only,
// hand the released position to the same planner as the scene control.
function installDragPlanner(currentCombat,start) {
  const proto=CONFIG.MeasuredTemplate.objectClass.prototype;
  const nativeMove=proto._onDragLeftMove,nativeDrop=proto._onDragLeftDrop,nativeCancel=proto._onDragLeftCancel;
  const drags=new WeakMap();
  function begin(object) {
    const row=templateRow(object.document);
    if(!row) return;
    const state=moveState(row,currentCombat);
    const drag={template:row.template,state,ruler:createMovementRuler(state.scale)};
    drags.set(object,drag);
    return drag;
  }
  function target(drag,event) {
    const {from,budget,scale}=drag.state,{origin,destination}=event.interactionData;
    const aim={x:from.x+destination.x-origin.x,y:from.y+destination.y-origin.y};
    return movementDestination(from,aim,budget,scale,event.shiftKey);
  }
  function end(object) {
    drags.get(object)?.ruler.destroy();
    drags.delete(object);
  }
  proto._onDragLeftMove=function(event) {
    const result=nativeMove.call(this,event);
    const drag=drags.get(this)??begin(this);
    if(drag) {
      const point=target(drag,event);
      const clone=event.interactionData.clones?.find(c=>c._original===this);
      if(clone) movePreview(clone,point);
      drag.ruler.show([drag.state.from,point]);
    }
    return result;
  };
  proto._onDragLeftDrop=function(event) {
    const drag=drags.get(this)??begin(this);
    if(!drag) return nativeDrop.call(this,event);
    const endpoint=target(drag,event);
    end(this);
    if(endpoint.x===drag.state.from.x && endpoint.y===drag.state.from.y) return;
    drag.pick={endpoint,free:!!event.shiftKey};
    // Foundry removes its native preview synchronously after the drop handler.
    queueMicrotask(()=>start(drag).catch(error=>{console.error(ID,error);ui.notifications.error("無法預覽模板移動。");}));
  };
  proto._onDragLeftCancel=function(event) {
    end(this);
    return nativeCancel.call(this,event);
  };
  Hooks.on("destroyMeasuredTemplate",end);
}
