import {test} from "node:test";
import assert from "node:assert/strict";
import "./locale-fixture.mjs";
import {confirmZoneSave,setupInterface} from "../scripts/interface.mjs";
import {ID,entry,within,body,sourceBody,presetKey,turnKey,configFor,PRESETS,moveCovers,routeCovers,routeLength} from "../scripts/rules.mjs";
import {animateTemplateMove,stopTemplateAnimation} from "../scripts/movement-animation.mjs";
import {installTemplateHooks,movementError,movementWarnings,templatePoint} from "../scripts/templates.mjs";
import {installZoneAttacks} from "../scripts/zone-attacks.mjs";
import {inferDescription,planActivities} from "../scripts/description.mjs";
import {destination,movementDestination,trimRoute} from "../scripts/movement-ui.mjs";
import {resolveActivity} from "../scripts/activities.mjs";
import {choosePoint} from "../scripts/placement.mjs";
const point=(x,y=0,z=0)=>({x,y,z,rx:0,ry:0});

test("zone geometry uses the committed token destination during animation and preserves explicit waypoints",()=>{
  const parent={grid:{size:100,distance:5,units:"ft"}};
  const tok={parent,x:1200,y:0,width:1,height:1,elevation:0,
    _source:{x:100,y:200,width:2,height:1,elevation:5}};
  const zone={anchor:"follow",preset:"guardians"};
  assert.deepEqual(body(tok),{x:10,y:12.5,z:5,rx:2.5,ry:0});
  assert.equal(sourceBody(zone,tok).sourceRadius,5);
  assert.deepEqual(body(tok,{x:300,y:0,width:1,height:1,elevation:0}),point(17.5,2.5));
});

test("confirmed templates animate the outline and grid highlight through turns, including a return to the origin",async t=>{
  let time=0, frame, timeout;
  t.mock.method(performance,"now",()=>time);
  t.mock.method(globalThis,"setTimeout",callback=>{timeout=callback;return 1;});
  t.mock.method(globalThis,"clearTimeout",()=>{timeout=null;});
  const ticker={add:cb=>{frame=cb;},remove:()=>{frame=null;}};
  function vector(x=0,y=0) {
    return {x,y,set(a,b){this.x=a;this.y=b;},clone(){return {x:this.x,y:this.y};},
      copyFrom(p){this.set(p.x,p.y);}};
  }
  const scene={id:"map",grid:{size:100}};
  const route=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:100,y:0},{x:0,y:0}];
  const highlight={pivot:vector(2,3)};
  const object={isVisible:true,position:vector(),pivot:vector(),highlightGrid(){}};
  const doc={x:0,y:0,parent:scene,object};object.document=doc;
  for(const [name,value] of Object.entries({
    canvas:{ready:true,scene,app:{ticker},interface:{grid:{getHighlightLayer:()=>highlight}}},
    game:{},matchMedia:()=>({matches:false})
  })) {
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
    Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});
  }
  let arrived=false;
  const done=animateTemplateMove(doc,1,route);
  done.then(()=>{arrived=true;});
  assert.equal(animateTemplateMove(doc,1,route),done);
  for(const [at,x,y] of [[125,50,0],[250,100,0],[375,100,50],[500,100,100],[875,50,0]]) {
    time=at;frame();
    assert.deepEqual([object.position.x-object.pivot.x,object.position.y-object.pivot.y],[x,y]);
    assert.deepEqual([highlight.pivot.x,highlight.pivot.y],[2-x,3-y]);
    assert.deepEqual([doc.x,doc.y],[0,0]);
    assert.equal(arrived,false);
  }
  timeout(); // Background tabs may stop ticking.
  await done;
  assert.equal(arrived,true);
  assert.deepEqual([object.pivot.x,highlight.pivot.x,highlight.pivot.y],[0,2,3]);
  assert.equal(frame,null);
  assert.equal(animateTemplateMove(doc,1,route),done);

  const next=animateTemplateMove(doc,2,route);
  assert.notEqual(next,done);
  stopTemplateAnimation(object);
  await next;
  assert.equal(timeout,null);
  object.isVisible=false;
  const hidden=animateTemplateMove(doc,3,route);
  assert.equal(frame,null);
  timeout();
  await hidden;
});

test("bent routes use the whole budget, sweep each leg and never cut across the corner",()=>{
  const route=[point(0),point(20),point(20,30)];
  assert.equal(routeLength(route),50);
  assert.ok(movementError({moveRange:45},route[0],route[2],null,[route[1]]));
  for(const [target,path,end] of [[point(18),true,false],[point(20,28),true,true],
    [point(10,15),false,false],[point(0),false,false]]) {
    assert.equal(routeCovers(route,target,2,"path"),path);
    assert.equal(routeCovers(route,target,2,"end"),end);
  }
  // Being inside at a waypoint is not a new entry until the template has left.
  assert.equal(routeCovers([point(0),point(1),point(8)],point(0),2,"path"),false);
  assert.equal(routeCovers([point(0),point(8),point(0),point(8)],point(0),2,"path"),true);
  const loop=[point(0),point(20),point(0)];
  assert.equal(routeLength(loop),40);
  assert.ok(routeCovers(loop,point(19),2,"path"));
  assert.ok(!routeCovers(loop,point(19),2,"end"));
});
test("editing the cumulative distance truncates the chosen leg and preserves earlier waypoints",t=>{
  const prior=globalThis.canvas;
  t.after(()=>{globalThis.canvas=prior;});
  globalThis.canvas={grid:{isGridless:true}};
  const path=[[0,0],[400,0],[400,600]].map(([x,y])=>({x,y,elevation:5,free:true}));
  assert.deepEqual(trimRoute(path,20,0.05),path.slice(0,2));
  assert.deepEqual(trimRoute(path,35,0.05),[...path.slice(0,2),{...path[2],y:300}]);
  assert.deepEqual(trimRoute(path,15,0.05),[path[0],{...path[1],x:300}]);
  assert.deepEqual(trimRoute(path,50,0.05),path);
});
test("only the latest placement remains active, with matching metric radius and position", {timeout:2000}, async t => {
  const drawn=[], hooks=new Map(), board=new EventTarget();
  board.getBoundingClientRect=()=>({left:20,top:30,width:400,height:300});
  const scene={id:"metric",grid:{size:100,distance:1.5,units:"m"}};
  class Preview {
    constructor(doc){this.document=doc;this.renderFlags={set(){}};}
    async draw(){drawn.push(this);}
    destroy(){this.destroyed=true;}
  }
  class LocalDocument {
    constructor(data){Object.assign(this,data);}
    updateSource(point){Object.assign(this,point);}
  }
  const templates={constructor:{placeableClass:Preview},preview:{addChild:p=>p},getSnappedPoint:p=>p};
  const globals={
    canvas:{ready:true,scene,templates,mousePosition:{x:0,y:0},app:{canvas:board,screen:{width:800,height:600}},
      stage:{toLocal:({x,y})=>({x:x/2,y:y/2})}},
    window:new EventTarget(),CONFIG:{MeasuredTemplate:{documentClass:LocalDocument}},game:{user:{id:"player"}},
    foundry:{utils:{randomID:()=>String(drawn.length)}},ui:{notifications:{info(){}}},
    Hooks:{on:(name,fn)=>{hooks.set(name,fn);return fn;},off:(name,fn)=>{if(hooks.get(name)===fn)hooks.delete(name);}}
  };
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
    globalThis[key]=value;
  }
  const sheet={rendered:true,minimized:false,async minimize(){this.minimized=true;},async maximize(){this.minimized=false;}};
  const pick=()=>choosePoint(scene,3,{actor:{sheet}},{radius:20,preset:"rain"});
  const first=pick();
  await new Promise(resolve=>setImmediate(resolve));
  const second=pick();
  assert.equal(await first,null);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(drawn[0].destroyed && sheet.minimized);
  const preview=drawn[1];
  assert.ok(Math.abs(preview.document.distance-6.096)<1e-9);
  function pointer(type){board.dispatchEvent(Object.assign(new Event(type),{button:0,clientX:121,clientY:233,shiftKey:true}));}
  pointer("pointermove");
  assert.deepEqual([preview.document.x,preview.document.y],[101,203]);
  pointer("pointerdown");
  const center=await second;
  assert.ok(Math.abs(center.x-101*1.5/100/0.3048)<1e-9 && Math.abs(center.z-3/0.3048)<1e-9);
  assert.ok(preview.destroyed && !sheet.minimized && !hooks.size);
  sheet.minimized=true;
  const third=pick();
  await new Promise(resolve=>setImmediate(resolve));
  hooks.get("canvasTearDown")();
  assert.equal(await third,null);
  assert.ok(drawn[2].destroyed && sheet.minimized && !hooks.size);
});
test("path and endpoint modes include cylinder edges and the actual target footprint",()=>{
  const a={...point(0),height:10},b={...a,x:30},r=5;
  for(const target of [point(15),point(15,7,7)]) {
    const footprint={...target,ry:2};
    assert.ok(moveCovers(a,b,footprint,r,"path"));
    assert.ok(!moveCovers(a,b,footprint,r,"end"));
  }
  for(const mode of ["path","end"]) {
    assert.ok(!moveCovers(a,b,point(0),r,mode));
    assert.ok(!moveCovers(a,b,{...point(-8,0,10),rx:3},r,mode));
    assert.ok(moveCovers(a,{...a,x:3},point(1),r,mode));
    assert.ok(moveCovers(a,b,point(35,0,10),r,mode));
    assert.ok(!moveCovers(a,b,point(30,0,11),r,mode));
    assert.ok(!moveCovers(a,b,point(30,6),r,mode));
  }
});
test("movement waits for the original pointer to release and aims from the release event", {timeout:2000}, async t=>{
  const board=new EventTarget(), scene={id:"map",grid:{size:100,distance:5}};
  board.getBoundingClientRect=()=>({left:0,top:0,width:800,height:600});
  const globals={window:board,canvas:{ready:true,scene,stage:{toLocal:p=>p},app:{canvas:board,screen:{width:800,height:600}}},
    Hooks:{on:()=>1,off(){}},ui:{notifications:{info(){}}}};
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
    globalThis[key]=value;
  }
  const from={x:100,y:50,elevation:0}, document={...from,updateSource(p){Object.assign(this,p);}};
  const preview={document,renderFlags:{set(){}}};
  const template={object:{controlIcon:{visible:true,getBounds:()=>({contains:x=>Math.abs(x-from.x)<10})}}};
  const movement={template,from,preview,project:p=>destination(from,p,20,0.05)};
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const pointer=(type,x,id=1,shiftKey=false)=>board.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),
    {clientX:x,clientY:50,pointerId:id,isPrimary:true,shiftKey,button:type==="pointermove"?-1:0}));
  const choose=()=>choosePoint(scene,0,null,{radius:20},movement);
  let resolved=false;
  const first=choose().then(value=>{resolved=true;return value;});
  await tick();
  pointer("pointerup",300);                      // A toolbar click ending on the map.
  pointer("pointerdown",101);pointer("pointerup",101); // A click on the original handle.
  pointer("pointerdown",104);
  pointer("pointermove",750);
  assert.equal(document.x,500);
  pointer("pointerup",220,2);
  pointer("pointermove",180);
  await tick();
  assert.equal(resolved,false);
  pointer("pointerup",300);
  assert.deepEqual(await first,{endpoint:{...from,x:300},free:false});
  assert.equal(document.x,300);
  const shifted=choose();
  await tick();
  pointer("pointerdown",260);
  pointer("pointerup",265,1,true);
  assert.deepEqual(await shifted,{endpoint:{...from,x:265},free:true});
  const cancelled=choose();
  await tick();
  pointer("pointerdown",260);pointer("pointercancel",260);pointer("pointerup",340);
  assert.equal(await cancelled,null);
});
test("movement uses placement snaps, including reachable sites near the distance limit",t=>{
  const grid={getOffset:({x,y})=>({i:Math.floor(y/100),j:Math.floor(x/100)}),
    getAdjacentOffsets:()=>[],getCenterPoint:({i,j})=>({x:j*100+50,y:i*100+50}),
    getVertices:({i,j})=>[[0,0],[1,0],[1,1],[0,1]].map(([dx,dy])=>({x:(j+dx)*100,y:(i+dy)*100}))};
  const old=Object.getOwnPropertyDescriptor(globalThis,"canvas");
  globalThis.canvas={grid,templates:{getSnappedPoint:({x,y})=>({x:Math.round(x/50)*50,y:Math.round(y/50)*50})}};
  t.after(()=>old?Object.defineProperty(globalThis,"canvas",old):delete globalThis.canvas);
  const from={x:0,y:0,elevation:10},scale=0.05;
  for(const [x,y,sx,sy] of [[47,46,50,50],[96,98,100,100],[103,53,100,50]]) {
    assert.deepEqual(movementDestination(from,{x,y},60,scale),{...from,x:sx,y:sy});
  }
  const p={x:800,y:800},atLimit=movementDestination(from,p,3,scale);
  assert.ok(Math.hypot(atLimit.x,atLimit.y)*scale<=3 && atLimit.x+atLimit.y===50);
  const offGrid={...from,x:13,y:11};
  assert.deepEqual(movementDestination(offGrid,p,0.1,scale),offGrid);
  const aim={x:137,y:89};
  assert.deepEqual(movementDestination(from,aim,60,scale,true),{...from,...aim});
  grid.isGridless=true;
  assert.deepEqual(movementDestination(from,aim,60,scale),{...from,...aim});
});
test("edited distance stops on the chosen straight segment within the available movement",()=>{
  const from={x:100,y:50,elevation:20};
  assert.deepEqual(destination(from,{x:900,y:50},15,0.05),{x:400,y:50,elevation:20});
  assert.deepEqual(destination(from,{x:100,y:50},5,0.05),from);
  const backward=destination(from,{x:-100,y:-150},5,0.05);
  assert.ok(Math.hypot(backward.x-from.x,backward.y-from.y)*0.05<=5);
  assert.equal(backward.x-from.x,backward.y-from.y);
});
test("an explicit destination-only description enables the matching movement trigger",()=>{
  const draft=inferDescription("將此區域移動最多 30 呎，只對終點目標判定。");
  assert.equal(draft.fields.moveMode,"end");
  assert.ok(draft.fields.events.includes("sweep"));
  assert.equal(inferDescription(rainDescription).fields.moveMode,undefined);
});
test("one repeat workflow receives the planned targets, and the core fallback shares damage",async t=>{
  const item={system:{level:3},toObject:()=>({type:"spell",flags:{},system:{activities:{save:{type:"save"}}}})};
  const source={actor:{items:new Map([["item",item]])}};
  const zone={name:"Test",itemId:"item",repeat:"save",level:3,dc:15};
  const applied=[], targets=[5,20,null].map((total,i)=>({uuid:"token-"+i,object:{id:i},
    actor:{rollSavingThrow:async()=>total===null?[]:[{total}],applyDamage:async(d,opts)=>applied.push([i,d[0].value,opts.multiplier])}}));
  let activity,calls=0,damageRolls=0;
  globalThis.CONFIG={Item:{documentClass:class{
    constructor(raw) {
      activity={...raw.system.activities.save,save:{ability:new Set(["dex"]),dc:{value:15}},
        damage:{onSave:"half"},async rollDamage(){damageRolls++;return [{total:11,options:{type:"fire"}}];}};
      this.system={activities:new Map([["save",activity]])};
    }
    prepareData(){} prepareFinalAttributes(){}
  }}};
  globalThis.foundry={utils:{randomID:()=>"new-item"}};
  globalThis.game={modules:new Map([["midi-qol",{active:true}]])};
  globalThis.MidiQOL={completeActivityUse:async(a,usage)=>{
    calls++;
    assert.equal(a.target.affects.count,"3");
    assert.deepEqual(usage.midiOptions.targetUuids,targets.map(t=>t.uuid));
    assert.deepEqual([...usage.targets],targets.map(t=>t.object));
    assert.equal(usage.consume,false);
    return {aborted:false};
  }};
  t.after(()=>{for(const k of ["CONFIG","foundry","game","MidiQOL"]) delete globalThis[k];});
  assert.deepEqual(await resolveActivity(zone,source,targets),[]);
  assert.equal(calls,1);
  game.modules.get("midi-qol").active=false;
  assert.deepEqual(await resolveActivity(zone,source,targets),[targets[2]]);
  assert.deepEqual(applied,[[0,11,1],[1,11,0.5]]);
  assert.equal(damageRolls,1);
});
const rainDescription=`施法時間：動作
施法距離：120 呎
持續時間：專注，最長 1 分鐘
以射程內一點為中心、半徑 20 呎、高 40 呎的圓柱。後續回合採取一個魔法動作，使該圓柱形區域移動最多 60 呎。
區域出現時，其中的每個生物都須進行一次敏捷豁免。豁免失敗時受到 3d8 火焰傷害，成功時傷害減半。當區域移動至某個生物所占據的空間，或該生物進入區域或在其中結束自己的回合時，它也須進行這項豁免。每個生物每回合只進行這項豁免一次。
你對圓柱形區域內的生物進行法術攻擊擲骰時具有優勢。若命中，目標額外受到 1d6 黯蝕傷害。
法術位每高於 3 環一環，火焰傷害增加 1d8。`;
test("Chinese description separates radius, duration, save, attack rider and upcasting",()=>{
  const {fields:f,duration,effect}=inferDescription(rainDescription);
  assert.deepEqual([f.anchor,f.radius,f.height,f.placementRange,f.moveRange],["template",20,40,120,60]);
  assert.deepEqual(new Set(f.events),new Set(["appear","end","enter","sweep"]));
  assert.ok(f.moveAction && f.attackAdvantage);
  assert.deepEqual([f.limit,f.hitDice,f.hitType],[1,"1d6","necrotic"]);
  assert.deepEqual(duration,{value:"1",units:"minute",concentration:true});
  assert.equal(effect.ability,"dex");
  assert.equal(effect.onSave,"half");
  assert.deepEqual(effect.damage,{number:3,denomination:8,type:"fire",scaling:{mode:"whole",number:1}});
});
test("English and Chinese follow and fixed areas use only the stated triggers",()=>{
  const aura=inferDescription("A 15-foot Emanation around you moves with you. When a creature enters the area or ends its turn there it makes a Wisdom saving throw, once per turn.");
  assert.deepEqual([aura.fields.anchor,aura.fields.radius,aura.effect.ability],["follow",15,"wis"]);
  assert.deepEqual(aura.fields.events,["enter","end"]);
  const frost=inferDescription("以射程內一點為中心，半徑十五呎。當生物進入區域時，擲 [[/save ability=con dc=15]]。失敗受到 [[/damage 2d6 type=cold]]。每回合最多兩次。");
  assert.deepEqual([frost.fields.anchor,frost.fields.radius,frost.fields.limit],["fixed",15,2]);
  assert.deepEqual(frost.fields.events,["enter"]);
  assert.equal(frost.effect.dc,15);
  assert.equal(frost.effect.ability,"con");
  assert.equal(frost.effect.damage.type,"cold");
  const simplified=inferDescription("以射程内一点为中心，半径十五英尺。当生物进入区域时，进行一次体质豁免。失败受到 2d6 寒冷伤害。每回合最多两次。");
  assert.deepEqual([simplified.fields.anchor,simplified.fields.radius,simplified.fields.limit],["fixed",15,2]);
  assert.deepEqual(simplified.fields.events,["enter"]);
  assert.equal(simplified.effect.ability,"con");
  assert.equal(simplified.effect.damage.type,"cold");
});
test("incomplete or unsupported descriptions leave decisions open",()=>{
  const empty=inferDescription("施法距離：120 呎。");
  assert.equal(empty.fields.radius,undefined);
  assert.equal(empty.fields.anchor,undefined);
  assert.deepEqual(empty.fields.events,[]);
  const complex=inferDescription("在回合開始時，目標進行敏捷豁免，受到 2d8 火焰傷害與 1d6 寒冷傷害。");
  assert.equal(complex.incomplete,true);
  assert.equal(complex.effect.damage,null);
  assert.deepEqual(complex.fields.events,[]);
  assert.ok(complex.notes.some(n=>n.includes("回合開始")));
  const instant=inferDescription("An instantaneous 15-foot cone.");
  assert.equal(instant.fields.radius,undefined);
  assert.ok(instant.notes.length);
});
test("activities are proposed without writing, then reused after creation",()=>{
  const parsed=inferDescription(rainDescription);
  let count=0;
  const nextId=()=>String(++count);
  const item={type:"spell",system:{activities:{contents:[]}}};
  const first=planActivities(item,parsed,nextId);
  assert.deepEqual(item.system.activities.contents,[]);
  assert.deepEqual([first.start,first.repeat],["1","2"]);
  const [cast,save]=first.proposed;
  assert.ok(cast.consumption.spellSlot);
  assert.equal(save.consumption.spellSlot,false);
  assert.deepEqual(save.save.ability,["dex"]);
  item.system.activities.contents=[{...cast,id:cast._id},{...save,id:save._id,save:{ability:new Set(["dex"])},damage:{parts:[{types:new Set(["fire"])}]}}];
  assert.deepEqual(planActivities(item,parsed,nextId),{start:"1",repeat:"2",proposed:[]});
  item.system.activities.contents.push({...item.system.activities.contents[1],id:"alternative"});
  assert.equal(planActivities(item,parsed,nextId).repeat,"");
  item.system.activities.contents=[];
  assert.equal(planActivities(item,inferDescription("敏捷豁免，2d6 火焰傷害加 1d4 寒冷傷害。"),nextId).repeat,"");
});
test("an outside-to-outside drag enters a stationary or moving aura",()=>{
  assert.ok(Math.abs(entry(point(-30),point(30),point(0),10).x+10)<0.001);
  assert.equal(entry(point(-30),point(30),point(0),10,true),null);
  assert.equal(entry(point(-30,12),point(30,12),point(0),10),null);
  assert.equal(entry(point(0),point(1),point(0),10),null);
});
test("the edge is inclusive, including height and larger tokens",()=>{
  assert.equal(within(point(0),point(0,0,10),10),true);
  assert.equal(within(point(0),point(0,0,10.1),10),false);
  assert.equal(within({...point(0),rx:2.5},point(12.5),10),true);
});
test("map scale and translated 2024 item names",()=>{
  const token={parent:{grid:{size:100,distance:1.524,units:"m"}},width:1,height:1,x:100,y:0,elevation:0};
  assert.ok(Math.abs(body(token).x-7.5)<1e-8);
  const item={name:"靈體守衛 Spirit Guardians",type:"spell",system:{source:{rules:"2024"}}};
  assert.equal(presetKey(item),"guardians");
  item.system.source.rules="2014";
  assert.equal(presetKey(item),undefined);
});
test("turn keys change for different combatants in the same round",()=>{
  assert.notEqual(turnKey({id:"c"},{round:1,combatantId:"a"}),turnKey({id:"c"},{round:1,combatantId:"b"}));
});

const scene={grid:{size:100,distance:5,units:"ft"}};
const tokenAt=(x,y,width=1,height=1)=>({parent:scene,width,height,x:x*100,y:y*100,elevation:0});
const woodland={preset:"woodland",anchor:"follow"};
test("Rain of Fire and arbitrary abilities select independent template configurations", t=>{
  globalThis.game={settings:{get:()=>true}};
  t.after(()=>delete globalThis.game);
  const item={name:"火焰之雨Rain of Fire",type:"spell",getFlag:()=>undefined,
    system:{activities:{contents:[{id:"cast",activation:{type:"action"}},{id:"save",save:{}}]}}};
  const rain=configFor(item);
  assert.equal(rain.start,"cast");
  assert.equal(rain.repeat,"save");
  assert.equal(rain.anchor,"template");
  assert.deepEqual([rain.radius,rain.height,rain.placementRange,rain.moveRange],[20,40,120,60]);
  assert.equal(rain.moveAction,true);
  assert.equal(rain.includeSource,true);
  assert.equal(rain.attackAdvantage,true);
  assert.deepEqual([rain.hitDice,rain.hitType,PRESETS.rain.save,PRESETS.rain.damage],["1d6","necrotic","dex","fire"]);
  assert.deepEqual(new Set(rain.events),new Set(["appear","sweep","enter","end"]));
  item.name="Conjure Woodland Beings";
  assert.ok(!configFor(item).events.includes("appear"));
  item.name="Spirit Guardians";
  assert.deepEqual(new Set(configFor(item).events),new Set(["appear","sweep","enter","end"]));
  assert.equal(configFor(item).limit,1);
  game.settings.get=(_id,key)=>key!=="guardiansOnCast";
  assert.deepEqual(new Set(configFor(item).events),new Set(["sweep","enter","end"]));
  const custom={mode:"custom",anchor:"template",start:"cast",repeat:"save",radius:12,height:15,events:["enter"],limit:2};
  item.type="feat";item.getFlag=()=>custom;
  assert.deepEqual(configFor(item),custom);
});
test("cylinder tests include the base, roof, horizontal sweep and vertical entry",()=>{
  const cylinder={...point(0,0,10),height:40};
  assert.ok(within(cylinder,point(20,0,50),20));
  assert.ok(!within(cylinder,point(0,0,9),20));
  assert.ok(!within(cylinder,point(0,0,51),20));
  assert.ok(!within(cylinder,point(21,0,30),20));
  assert.ok(within(cylinder,{...point(22,0,30),rx:2.5},20));
  assert.ok(entry(point(0,0,-10),point(0,0,70),cylinder,20));
  assert.ok(entry({...cylinder,x:-40},{...cylinder,x:40},point(0,0,30),20));
  assert.equal(entry({...cylinder,x:-40},{...cylinder,x:40},point(0,0,51),20),null);
  assert.equal(entry(point(0,0,-10),point(0,0,70),cylinder,20,true),null);
  const m={parent:{grid:{size:100,distance:1.524,units:"m"}},x:100,y:200,elevation:3.048};
  const p=templatePoint(m,{height:40});
  assert.ok(Math.abs(p.z-10)<1e-8 && Math.abs(p.x-5)<1e-8 && Math.abs(p.y-10)<1e-8);
  assert.equal(p.height,40);
});
test("a template move checks distance and ownership of the turn and offers timing exceptions",()=>{
  const state={combatantId:"caster",round:2,turn:0};
  const combat={id:"fight",...state,current:state,combatant:{token:{uuid:"token"}}};
  const zone={sourceUuid:"token",castTurn:{combatId:"fight",round:1,turn:0},moveAction:true,moveRange:60};
  const move=(to,opts={})=>movementError({...zone,...opts.zone},point(0),to,opts.combat??combat);
  assert.equal(move(point(60)),undefined);
  assert.ok(move(point(60,0,1)));
  const castTurn={...combat,round:1};
  assert.equal(move(point(5),{combat:castTurn}),undefined);
  assert.deepEqual(movementWarnings(zone,combat,false),[]);
  assert.deepEqual(movementWarnings(zone,castTurn,false),["move.BeforeNextTurn"]);
  assert.deepEqual(movementWarnings(zone,castTurn,true),["move.BeforeNextTurn","move.ActionUsed"]);
  assert.deepEqual(movementWarnings(zone,combat,true),["move.ActionUsed"]);
  assert.deepEqual(movementWarnings({...zone,moveAction:false},castTurn,true),[]);
  assert.deepEqual(movementWarnings(zone,null,true),[]);
  assert.ok(move(point(5),{combat:{...combat,combatant:{token:{uuid:"other"}}}}));
  assert.equal(move(point(5),{zone:{moveAction:false},combat:{...combat,round:1}}),undefined);
  assert.equal(move(point(100),{zone:{moveRange:0}}),undefined);
});
test("retries delivered as id-only changes confirm on the mover and recheck the turn",async t=>{
  const hooks=new Map(), prompts=[], applied=[], optionsSeen=[], sweeps=[];
  const user={id:"player",active:true}, state={round:2,combatantId:"Caster",turn:0};
  const combat={id:"fight",...state,current:state,combatant:{token:{uuid:"source"}}};
  const scene={id:"map",grid:{size:100,distance:5},templates:new Map()};
  const zone={name:"Ember Ring",sourceUuid:"source",sourceScene:scene.id,templateId:"area",moveRange:60,moveAction:true};
  const flags={effect:"effect",moveTurn:turnKey(combat,state)};
  const template={id:"area",uuid:"template",parent:scene,x:0,y:0,elevation:0,
    getFlag:(_,k)=>flags[k],unsetFlag:(_,k)=>delete flags[k],testUserPermission:u=>u===user,
    update:(changes,options)=>{applied.push(changes);optionsSeen.push(options);}};
  scene.templates.set(template.id,template);
  const docs={effect:{getFlag:()=>zone},source:{actor:{}}};
  const gm={id:"gm",isGM:true,isActiveGM:true};
  const globals={Hooks:{on:(name,fn)=>hooks.set(name,fn)},fromUuidSync:uuid=>docs[uuid],canvas:{scene},CONFIG:{queries:{}},
    game:{user:gm,i18n:{lang:"zh-TW"},users:new Map([[user.id,user],[gm.id,gm]]),modules:new Map(),actors:{contents:[]},scenes:[]},
    foundry:{utils:{deepClone:structuredClone,getProperty:(obj,path)=>path.split(".").reduce((v,k)=>v?.[k],obj)},
      applications:{api:{DialogV2:{confirm:options=>new Promise(resolve=>prompts.push({user:game.user,options,resolve}))}}}}};
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
    globalThis[key]=value;
  }
  const errors=[];
  installTemplateHooks({live:()=>true,currentCombat:()=>combat,swept:(...args)=>sweeps.push(args),warn:e=>errors.push(e)});
  user.query=(key,data)=>{
    assert.equal(key,ID+".confirmMove");
    assert.deepEqual(data.reasons,["move.ActionUsed"]);
    const sender=globalThis.game;
    globalThis.game={...sender,user,i18n:{lang:"en"}};
    try {return CONFIG.queries[key](structuredClone(data));}
    finally {globalThis.game=sender;}
  };
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  async function submit(id) {
    flags.moveRequest={id,revision:0,turn:flags.moveTurn,mode:"path",from:{x:0,y:0,elevation:0},
      via:[{x:40,y:100,elevation:0}],to:{x:80,y:0,elevation:0}};
    hooks.get("updateMeasuredTemplate")(template,{flags:{[ID]:{moveRequest:{id}}}},{},user.id);
    await tick();
    const prompt=prompts.shift();
    assert.equal(prompt?.user,user);
    assert.equal(prompt.options.window.title,"Move template · Ember Ring");
    assert.match(prompt.options.content,/The caster has already used an action this turn\./);
    return prompt;
  }
  (await submit("cancel")).resolve(null);
  await tick();
  assert.equal(flags.moveRequest,undefined);
  assert.equal(applied.length,0);
  const stale=await submit("late");
  state.round++;
  stale.resolve(true);
  await tick();
  assert.equal(applied.length,0);
  flags.moveTurn=turnKey(combat,state);
  (await submit("retry")).resolve(true);
  await tick();
  assert.deepEqual(applied.map(move=>move.x),[80]);
  assert.equal(optionsSeen[0].zoneMove,true);
  assert.deepEqual(optionsSeen[0].zoneRoute.map(p=>[p.x,p.y]),[[0,0],[40,100],[80,0]]);
  assert.equal(sweeps.length,1);
  assert.deepEqual(errors,[]);
});
test("attack bonuses respect the chosen attack type, caster, target and hit",async t=>{
  const hooks=new Map(), caster={uuid:"caster"};
  globalThis.Hooks={on:(name,fn)=>hooks.set(name,fn)};
  globalThis.game={modules:new Map([["midi-qol",{active:true}]]),user:{targets:new Set()}};
  globalThis.canvas={scene};
  globalThis.CONFIG={Dice:{DamageRoll:class {
    constructor(formula,data,options){Object.assign(this,{formula,options});}
    async evaluate(){return this;}
  }}};
  t.after(()=>{for(const key of ["Hooks","game","canvas","CONFIG"]) delete globalThis[key];});
  const zone={anchor:"template",radius:10,height:15,attackKind:"weapon",attackAdvantage:true,hitDice:"2d6",hitType:"cold"};
  const split=installZoneAttacks(()=>[{source:{actor:caster},zone}],()=>({...point(0),height:15}));
  const activity={actor:caster,attack:{type:{classification:"weapon"}},attackRollPerTarget:"default"};
  const inside={document:{...tokenAt(0,0),uuid:"inside"}}, outside={document:{...tokenAt(5,0),uuid:"outside"}};
  const single={midiOptions:{targetsToUse:new Set([inside])}};
  assert.ok(split(activity,{}));
  assert.ok(!split(activity,single));
  zone.anchor="fixed";
  assert.ok(split(activity,{}));
  assert.ok(!split({...activity,actor:{uuid:"other"}},{}));
  assert.ok(!split({...activity,attack:{type:{classification:"spell"}}},{}));
  const existing={options:{type:"fire"}}, grants=[];
  const workflow={activity,targets:new Set([inside]),hitTargets:new Set([inside]),isCritical:true,
    bonusDamageRolls:[existing],attackRollModifierTracker:{advantage:{add:(...args)=>grants.push(args)}},
    async setBonusDamageRolls(rolls){this.bonusDamageRolls=rolls;}};
  hooks.get("midi-qol.preAttackRollConfig")(workflow);
  await hooks.get("midi-qol.DamageRollComplete")(workflow);
  await hooks.get("midi-qol.DamageRollComplete")(workflow);
  await hooks.get("midi-qol.RollComplete")(workflow);
  assert.equal(grants.length,1);
  assert.equal(workflow.bonusDamageRolls.length,2);
  assert.equal(workflow.bonusDamageRolls[0],existing);
  assert.equal(workflow.bonusDamageRolls[1].options.type,"cold");
  assert.ok(workflow.bonusDamageRolls[1].options.isCritical);
  zone.exempt=["inside"];
  workflow.bonusDamageRolls=[existing];
  hooks.get("midi-qol.preAttackRollConfig")(workflow);
  await hooks.get("midi-qol.DamageRollComplete")(workflow);
  await hooks.get("midi-qol.RollComplete")(workflow);
  assert.equal(grants.length,1);
  assert.deepEqual(workflow.bonusDamageRolls,[existing]);
  workflow.targets=new Set([outside]);workflow.hitTargets=new Set([outside]);workflow.bonusDamageRolls=[existing];
  hooks.get("midi-qol.preAttackRollConfig")(workflow);
  await hooks.get("midi-qol.DamageRollComplete")(workflow);
  await hooks.get("midi-qol.RollComplete")(workflow);
  assert.equal(grants.length,1);
  assert.deepEqual(workflow.bonusDamageRolls,[existing]);
});
test("woodland covers the highlighted 2-by-1 offset on entry, sweep and turn end",()=>{
  const source=tokenAt(0,0), aura=sourceBody(woodland,source);
  const edge=body(tokenAt(2,-1)), outside=body(tokenAt(3,-1));
  assert.ok(within(aura,edge,10));
  assert.ok(!within(aura,body(tokenAt(2,2)),10));
  assert.ok(!within(aura,outside,10));
  assert.ok(entry(outside,edge,aura,10));
  assert.ok(entry(sourceBody(woodland,source,tokenAt(-1,0)),aura,edge,10));
  assert.equal(entry(edge,body(tokenAt(1,-1)),aura,10),null);
  assert.ok(!within(aura,{...edge,z:10},10));
});
test("emanation size scales once with the caster, while custom radii retain their geometry",()=>{
  const large=tokenAt(0,0,2,2);
  const guardians=sourceBody({preset:"guardians",anchor:"follow"},large);
  assert.ok(within(guardians,body(tokenAt(4,2)),15));
  assert.ok(!within(guardians,body(tokenAt(4,3)),15));
  assert.equal(sourceBody(woodland,tokenAt(0,0,1,2)).sourceRadius,5);
  assert.deepEqual(sourceBody({mode:"custom",anchor:"follow"},large),body(large));
  assert.deepEqual(sourceBody({mode:"custom",anchor:"fixed"},large),body(large));
  const medium=sourceBody(woodland,tokenAt(0,0));
  assert.ok(within(medium,body(tokenAt(2,1,2,2)),10));
  assert.ok(!within(medium,body(tokenAt(3,1,2,2)),10));
});

test("save prompts use the activity ability and the current world setting's recipient", async t => {
  const gm = {id:"gm",isGM:true,active:true};
  const secondGM = {id:"secondGM",isGM:true,active:true};
  const owner = {id:"owner",active:true}, caster = {id:"caster",active:true};
  const users = [secondGM, {id:"observer",active:true}, owner, caster, gm];
  users.activeGM = gm;
  users.get = id => users.find(user => user.id === id);
  const owners = new Set([owner,caster]);
  const source = {name:"Druid <Ivy>", actor:{testUserPermission:(user,level)=>level==="OWNER" && owners.has(user)}};
  const zone = {name:"Rain",preset:"rain",userId:caster.id}, target = {name:"Scout"};
  const requests = [], settings = new Map();
  let response = true;
  globalThis.game = {users,user:gm,i18n:{lang:"zh-TW"},settings:{
    register:(id,key,data)=>{data.value=data.default;settings.set(id+"."+key,data);},
    get:(id,key)=>settings.get(id+"."+key).value
  }};
  const hooks=new Map();
  globalThis.Hooks = {on:(name,fn)=>hooks.set(name,fn),once:(name,fn)=>hooks.set(name,fn)};
  globalThis.CONFIG = {queries:{},DND5E:{abilities:{dex:{label:"Dexterity"}}}};
  globalThis.foundry = {applications:{api:{DialogV2:{confirm:async options => {
    requests.push({recipient:game.user,options});
    return response;
  }}}}};
  t.after(()=>{delete globalThis.game; delete globalThis.Hooks; delete globalThis.foundry; delete globalThis.CONFIG;});
  gm.isSelf=true;
  const languageOf=user=>user===gm?"zh-TW":user===caster?"zh-CN":"en";
  for(const recipient of [owner,caster]){
    recipient.query=(key,payload)=>{
      assert.equal(key,ID+".confirmWoodlandSave");
      assert.deepEqual(payload,{name:zone.name,source:source.name,target:target.name,ability:"dex"});
      const sender=globalThis.game;
      globalThis.game={...sender,user:recipient,i18n:{lang:languageOf(recipient),localize:()=>recipient===caster?"敏捷":"Dexterity"}};
      try {return CONFIG.queries[key](structuredClone(payload));}
      finally {globalThis.game=sender;}
    };
  }

  setupInterface(()=>{});
  game.i18n.localize=()=>"敏捷";
  hooks.get("setup")?.();
  const setting = settings.get(ID+".woodlandSaveController");
  assert.equal(setting.scope,"world");
  assert.equal(setting.default,"gm");
  assert.equal(setting.restricted,true);
  async function expectPrompt(recipient) {
    assert.equal(await confirmZoneSave(zone,source,target),response===true);
    assert.equal(requests.length,1);
    const request=requests.pop();
    assert.equal(request.recipient,recipient);
    assert.equal(request.options.window.title,zone.name);
    const expected={"zh-TW":"敏捷豁免嗎","zh-CN":"敏捷豁免吗",en:"Dexterity saving throw"};
    assert.ok(request.options.content.includes(expected[languageOf(recipient)]));
    assert.ok(request.options.content.includes("Druid &lt;Ivy&gt;"));
  }
  await expectPrompt(gm);
  setting.value = "player";
  await expectPrompt(caster);
  zone.userId = secondGM.id;
  await expectPrompt(owner);
  zone.userId = caster.id;
  caster.active = false;
  await expectPrompt(owner);
  caster.active = true;
  owners.delete(caster);
  await expectPrompt(owner);
  owner.active = false;
  response = false;
  await expectPrompt(gm);
  setting.value = "gm";
  owner.active = true;
  response = null;
  await expectPrompt(gm);
});
