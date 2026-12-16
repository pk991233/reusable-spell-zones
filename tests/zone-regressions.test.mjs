import {test} from "node:test";
import assert from "node:assert/strict";
import "./locale-fixture.mjs";
import {ID,asksForSave,choosesExemptions,configFor,needsTemplate,presetKey,selectedMoveTargets} from "../scripts/rules.mjs";
import {castChoices} from "../scripts/interface.mjs";
import {castMetadata} from "../scripts/activities.mjs";

test("both dnd5e 5.x message schemas retain the selected slot and concentration effect",()=>{
  const spell={system:{level:3}}, usage={scaling:0};
  const legacy={flags:{dnd5e:{use:{spellLevel:5,concentrationId:"old"}}}};
  const modern={...legacy,system:{spellLevel:6,concentration:"new"}};
  assert.deepEqual(castMetadata(spell,usage,{message:legacy}),{level:5,concentrationId:"old"});
  assert.deepEqual(castMetadata(spell,usage,{message:modern}),{level:6,concentrationId:"new"});
  assert.deepEqual(castMetadata(spell,{scaling:1},{}),{level:4,concentrationId:undefined});
});
import {inferDescription,planActivities} from "../scripts/description.mjs";
import {endZone,expiryTracker,isEnding} from "../scripts/lifecycle.mjs";
import {reviewMove} from "../scripts/movement-ui.mjs";
import {installTemplateHooks} from "../scripts/templates.mjs";
import {followAuras,syncGuardianSlow} from "../scripts/guardian-aura.mjs";

function globalFor(context,key,value) {
  const old=Object.getOwnPropertyDescriptor(globalThis,key);
  globalThis[key]=value;
  context.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
}

test("one aura move shares the first entry across waypoints and respects the configured re-entry limit",async context=>{
  globalFor(context,"Hooks",{once(){}});
  const {movementBatches}=await import("../scripts/main.mjs");
  const scene={grid:{size:100,distance:5,units:"ft"}};
  const token=(id,x,y,elevation=0)=>({id,uuid:id,parent:scene,actor:{type:"npc"},width:1,height:1,x,y,elevation});
  const caster=token("caster",0,0), first=token("first",400,0), second=token("second",800,400);
  const exempt=token("exempt",500,0), high=token("above",400,0,50);
  scene.tokens=[caster,second,exempt,first,high];
  const zone={anchor:"follow",radius:5,events:["sweep","enter"],limit:1,exempt:[exempt.uuid]};
  const row={source:caster,zone};
  const origin={x:0,y:0}, corner={x:800,y:0}, end={x:800,y:800};
  const route=[origin,corner,end,corner,origin];
  assert.deepEqual(movementBatches(row,caster,route),[[second,first]]);
  zone.limit=2;
  assert.deepEqual(movementBatches(row,caster,route),[[second,first],[second,first]]);
  assert.deepEqual(movementBatches(row,caster,[origin,{...corner,teleport:true}]),[]);
  assert.deepEqual(movementBatches(row,first,[corner,origin]),[[first]]);
  zone.events=["enter"];
  assert.deepEqual(movementBatches(row,caster,route),[]);
});

test("guardian speeds use one actor effect across repeated syncs and repair only owned duplicates",async context=>{
  globalFor(context,"CONST",{ACTIVE_EFFECT_MODES:{MULTIPLY:1}});
  const docs=new Map(), writes=[];
  const actor={effects:{
    filter:fn=>[...docs.values()].filter(fn),some:fn=>[...docs.values()].some(fn),
    get:id=>docs.get(id),has:id=>docs.has(id)
  },async createEmbeddedDocuments(_, [data],options){
    assert.equal(options.keepId,true);
    assert.equal(data.changes.length,5);
    assert.ok(data.changes.every(c=>c.mode===1 && c.value==="0.5"));
    writes.push("create");docs.set(data._id,{id:data._id,getFlag:()=>true});
  },async deleteEmbeddedDocuments(_,ids){writes.push("delete");for(const id of ids) docs.delete(id);}};
  docs.set("other",{id:"other",getFlag:()=>false});
  await syncGuardianSlow(actor,true);
  const canonical=[...docs.keys()][1];assert.equal(canonical.length,16);
  await syncGuardianSlow(actor,true);
  docs.set("legacy",{id:"legacy",getFlag:()=>true});await syncGuardianSlow(actor,true);
  assert.deepEqual([...docs.keys()],["other",canonical]);
  await syncGuardianSlow(actor,true);await syncGuardianSlow(actor,false);await syncGuardianSlow(actor,false);
  assert.deepEqual([...docs.keys()],["other"]);assert.deepEqual(writes,["create","delete","delete"]);
});

test("cast exemptions are independent of traits with backward compatible guardian defaults",context=>{
  globalFor(context,"game",{settings:{get:()=>true}});
  const item=(name,flag)=>({type:"spell",name,system:{activities:{contents:[]}},getFlag:()=>flag});
  for(const [name,defaultValue] of [["Spirit Guardians",true],["Conjure Woodland Beings",false],["Rain of Fire",false]]) {
    assert.equal(choosesExemptions(configFor(item(name))),defaultValue);
    assert.equal(asksForSave(configFor(item(name))),name==="Conjure Woodland Beings");
    for(const value of [true,false]) assert.equal(asksForSave(configFor(item(name,{mode:"auto",askForSave:value}))),value);
    for(const value of [true,false]) assert.equal(choosesExemptions(configFor(item(name,{mode:"auto",chooseExempt:value}))),value);
  }
  assert.equal(choosesExemptions({mode:"custom",traits:"guardians"}),true);
  assert.equal(choosesExemptions({mode:"custom",traits:"guardians",chooseExempt:false}),false);
  assert.equal(choosesExemptions({mode:"custom",traits:"woodland"}),false);
  assert.equal(asksForSave({traits:"woodland"}),true);
  assert.equal(asksForSave({traits:"woodland",askForSave:false}),false);
  assert.equal(asksForSave({traits:"guardians",askForSave:true}),true);
});

test("casting prechecks only this item's visible creatures and deduplicates linked tokens",async context=>{
  const source={id:"caster",actorLink:true,actor:{uuid:"Actor.caster",system:{details:{}}},object:{isVisible:true}};
  const actor={uuid:"Actor.ally"};
  const ally={actorLink:true,actor,name:"Ally",object:{isVisible:true}};
  const mob={uuid:"Scene.one.Token.mob1",actor:{},name:"Mob",object:{isVisible:true}};
  source.parent={tokens:[source,ally,{...ally,name:"Duplicate"},mob,{...mob,uuid:"Scene.one.Token.mob2"},
    {...mob,uuid:"hidden",name:"Secret",hidden:true}]};
  let content, calls=0;
  const item={uuid:"Actor.caster.Item.spell",name:"Example",getFlag:()=>({itemUuid:"Actor.caster.Item.spell",targets:[actor.uuid,mob.uuid,"hidden"]})};
  globalFor(context,"game",{user:{isGM:false}});
  globalFor(context,"foundry",{applications:{api:{DialogV2:{prompt:async options=>{content=options.content;calls++;return null;}}}}});
  const custom={anchor:"follow",chooseExempt:true};
  assert.equal(await castChoices(custom,source,item),null);
  assert.equal((content.match(/name="exclude"/g)??[]).length,3);
  assert.equal((content.match(/ checked/g)??[]).length,2);
  assert.doesNotMatch(content,/Duplicate|Secret|name="type"/);
  await castChoices(custom,source,{...item,uuid:"Actor.other.Item.copy"});
  assert.doesNotMatch(content,/ checked/);
  await castChoices({anchor:"follow",traits:"guardians",chooseExempt:false},source,item);
  assert.match(content,/name="type"/);assert.doesNotMatch(content,/name="exclude"/);
  assert.deepEqual(await castChoices({anchor:"follow",traits:"woodland",chooseExempt:false},source,item),{exempt:[]});
  assert.equal(calls,3);
});

test("all following areas draw their own footprint and stay attached without creating another rules source",context=>{
  const scene={grid:{size:100,distance:5,units:"ft"}};
  globalFor(context,"canvas",{ready:true,scene});
  globalFor(context,"game",{user:{isGM:false}});
  const graphics=[];
  class Graphic {
    position={set:(x,y)=>{this.center=[x,y];}};
    clear(){return this;}
    lineStyle(){return this;}
    beginFill(_color,alpha){this.fill=alpha;return this;}
    drawCircle(x,y,r){this.radius=r;return this;}
    drawRoundedRect(...bounds){this.bounds=bounds;return this;}
    endFill(){return this;}
    destroy(){this.destroyed=true;this.parent=null;}
  }
  globalFor(context,"PIXI",{Graphics:Graphic});
  const placeable=()=>({document:{getCenterPoint:()=>({x:source.width*50,y:source.height*50})},
    addChildAt(g){graphics.push(g);g.parent=this;return g;}});
  const source={parent:scene,object:placeable(),width:1,height:1,x:100,y:200};
  const zone={anchor:"follow",preset:"guardians",radius:15};
  let rows=[{source,zone,effect:{uuid:"cast"}}];
  const auras=followAuras(()=>rows);
  auras.refresh();auras.refresh();
  assert.equal(graphics.length,1);
  assert.equal(graphics[0].eventMode,"none");
  assert.deepEqual(graphics[0].center,[50,50]);
  assert.equal(graphics[0].radius,350);
  source.x+=500;source.width=2;auras.refresh();
  assert.equal(graphics.length,1);
  assert.deepEqual(graphics[0].center,[100,50]);
  assert.equal(graphics[0].radius,400);
  source.hidden=true;auras.refresh();assert.ok(graphics[0].destroyed);
  source.hidden=false;auras.refresh();
  source.object=placeable();auras.refresh();
  assert.ok(graphics[1].destroyed);assert.equal(graphics[2].parent,source.object);
  auras.clear();assert.ok(graphics[2].destroyed);
  auras.refresh();assert.equal(graphics[3].parent,source.object);
  rows=[];auras.refresh();assert.ok(graphics[3].destroyed);
  rows=[{source,zone:{...zone,anchor:"fixed"},effect:{uuid:"fixed"}},{source,zone:{...zone,preset:"woodland"},effect:{uuid:"woodland"}}];
  auras.refresh();assert.equal(graphics.length,5);assert.equal(graphics[4].radius,400);
  rows.push({source,zone:{anchor:"follow",radius:10},effect:{uuid:"custom"}});
  auras.refresh();assert.deepEqual(graphics[5].bounds,[-250,-200,500,400,200]);
  const clone={...placeable(),isPreview:true,_original:source.object};
  canvas.tokens={preview:{children:[clone]}};
  auras.refresh();auras.refresh();
  assert.equal(graphics.length,8);
  assert.deepEqual(graphics.slice(6).map(g=>[g.parent===clone,g.fill,g.eventMode]),[[true,0,"none"],[true,0,"none"]]);
  assert.equal(graphics[4].fill,0.09);
  auras.forget(clone);canvas.tokens.preview.children=[];
  assert.ok(graphics[6].destroyed && graphics[7].destroyed);
  assert.ok(!graphics[4].destroyed && !graphics[5].destroyed);
  rows=[];auras.refresh();assert.ok(graphics[4].destroyed && graphics[5].destroyed);
});

test("preset aliases must match the complete name or a stable identifier",()=>{
  const spell={type:"spell",system:{},name:""};
  for(const [name,key] of [
    ["火焰之雨Rain of Fire","rain"],["Rain of Fire（火焰之雨）","rain"],
    ["靈體守衛 Spirit Guardians (2024)","guardians"],["咒喚林地精群","woodland"],
    ["咒喚靈地精群","woodland"],
    ["強化靈體守衛 Greater Spirit Guardians",undefined],["火焰之雨護盾 Rain of Fire Shield",undefined],
    ["雨幕 Rain of Fire",undefined],["Rain of Fire 2",undefined]
  ]) assert.equal(presetKey({...spell,name}),key,name);
  assert.equal(presetKey({...spell,name:"改名的法術",system:{identifier:"spirit-guardians"}}),"guardians");
  assert.equal(presetKey({...spell,name:"Spirit Guardians",system:{source:{rules:"2014"}}}),undefined);
});

test("new save activities preserve either English word order and distinguish unknown from no damage",()=>{
  for(const [clause,expected] of [
    ["On a successful save, it takes half as much damage.","half"],
    ["or half as much damage on a successful one.","half"],
    ["On a success, it takes no damage.","none"],["No damage on a successful save.","none"],
    ["A successful save also ends the spell.",null]
  ]) {
    const parsed=inferDescription("Make a Dexterity saving throw. On a failure, take 3d8 fire damage. "+clause);
    let id=0;
    const plan=planActivities({type:"spell",system:{activities:{contents:[]}}},parsed,()=>String(++id));
    assert.equal(parsed.effect.onSave,expected,clause);
    assert.equal(plan.proposed.find(a=>a._id===plan.repeat).damage.onSave,expected,clause);
  }
});

test("exclusions keep unseen targets in the GM's result while explicit move-only and old requests keep their meaning",()=>{
  const actor={id:"visible"}, secret={id:"secret",hidden:true}, other={id:"other"};
  const all=[actor,secret,other];
  assert.deepEqual(selectedMoveTargets(all,{excluded:[]}),all);
  assert.deepEqual(selectedMoveTargets(all,{excluded:["visible","other"]}),[secret]);
  assert.deepEqual(selectedMoveTargets(all,{resolveTargets:false,excluded:[]}),[]);
  assert.deepEqual(selectedMoveTargets(all,{selection:["visible"]}),[actor]);
  assert.deepEqual(selectedMoveTargets(all,{selection:[]}),[]);
});

test("overlapping expiry and template deletion end one cast once, including synthetic actors",async context=>{
  const actor={effects:new Map()}, scene={tokens:[{actor,actorLink:false}]};
  globalFor(context,"game",{user:{isActiveGM:true},time:{worldTime:60},actors:{contents:[]},scenes:[scene]});
  let deletes=0,release;
  const gate=new Promise(done=>{release=done;});
  const old={id:"old",uuid:"Actor.A.ActiveEffect.old",parent:actor,getFlag:()=>({expires:60}),
    async delete(){deletes++; await gate;actor.effects.delete(this.id);}};
  const recast={...old,id:"new",uuid:"Actor.A.ActiveEffect.new",getFlag:()=>({expires:120})};
  actor.effects.set(old.id,old);actor.effects.set(recast.id,recast);
  // Foundry collections iterate documents, unlike native Map's [id, value] iterator.
  actor.effects[Symbol.iterator]=actor.effects.values.bind(actor.effects);
  const tracker=expiryTracker();tracker.rebuild();
  const pending=[tracker.expire(),tracker.expire(),endZone(old)];
  assert.equal(isEnding(old),true);
  await Promise.resolve();assert.equal(deletes,1);
  release();await Promise.all(pending);
  await endZone(old);await tracker.expire();
  assert.equal(isEnding(old),false);assert.equal(deletes,1);assert.equal(actor.effects.get("new"),recast);
});

test("expiry tolerates an externally removed effect but a real deletion failure can retry",async context=>{
  globalFor(context,"game",{user:{isActiveGM:true}});
  const parent={effects:new Map()};
  const effect={parent,id:"one",uuid:"Actor.A.ActiveEffect.one",getFlag:()=>({}),delete:()=>{throw Error("offline");}};
  parent.effects.set(effect.id,effect);
  await assert.rejects(endZone(effect),/offline/);
  effect.delete=()=>{parent.effects.delete(effect.id);throw Error("already removed by dnd5e");};
  await endZone(effect);assert.equal(isEnding(effect),false);
});

test("visible fixed areas create one immovable template and end with their owning effect",async context=>{
  const handlers=new Map(), docs=new Map(),flags={},rows=new Map(), actor={effects:new Map()};
  const scene={id:"scene",grid:{size:100,distance:5},tokens:[],
    templates:rows,async createEmbeddedDocuments(type,[data]){
      const template={...data,id:data._id,uuid:"Scene.scene.MeasuredTemplate."+data._id,parent:this,getFlag:(_,k)=>data.flags[ID][k],
        async delete(){rows.delete(this.id);handlers.get("deleteMeasuredTemplate")(this);}};
      rows.set(template.id,template);handlers.get("createMeasuredTemplate")(template);
    }};
  const zone={anchor:"fixed",showTemplate:true,templateId:"circle",sourceUuid:"source",sourceScene:"scene",
    radius:10,point:{x:15,y:10,z:0},height:0};
  let casts=0,deletes=0;
  const effect={id:"cast",uuid:"effect",parent:actor,getFlag:(_,k)=>k==="zone"?zone:flags[k],
    setFlag:(_,k,v)=>{flags[k]=v;},async delete(){deletes++;actor.effects.delete(this.id);docs.delete(this.uuid);handlers.get("deleteActiveEffect")(this);}};
  actor.effects.set(effect.id,effect);docs.set(effect.uuid,effect);docs.set("source",{uuid:"source",actor});
  const scenes=[scene];scenes.get=id=>scenes.find(s=>s.id===id);
  globalFor(context,"game",{user:{isActiveGM:true},actors:{contents:[]},scenes});
  globalFor(context,"CONFIG",{queries:{}});globalFor(context,"Hooks",{on:(name,fn)=>handlers.set(name,fn)});
  globalFor(context,"ui",{notifications:{warn(){}}});globalFor(context,"fromUuidSync",uuid=>docs.get(uuid));
  const errors=[];installTemplateHooks({live:()=>true,warn:error=>errors.push(error),appeared:()=>casts++});
  assert.equal(needsTemplate(zone),true);
  assert.equal(needsTemplate({anchor:"fixed"}),false);assert.equal(needsTemplate({anchor:"fixed",showTemplate:false}),false);
  assert.equal(needsTemplate({anchor:"template"}),true);
  handlers.get("createActiveEffect")(effect);handlers.get("updateActiveEffect")(effect);
  await new Promise(done=>setImmediate(done));
  const template=rows.get("circle");
  assert.deepEqual([rows.size,casts,template.x,template.y],[1,1,300,200]);
  assert.equal(handlers.get("preUpdateMeasuredTemplate")(template,{x:500},{zoneMove:true}),false);
  await endZone(effect);await new Promise(done=>setImmediate(done));
  assert.deepEqual([rows.size,actor.effects.size,deletes],[0,0,1]);assert.deepEqual(errors,[]);
});

test("the player review sends only explicit opt-outs and never displays a hidden creature",async context=>{
  const scene={grid:{units:"ft",size:100,distance:5}},row={template:{parent:scene},zone:{name:"Rain",radius:20}};
  const actor={id:"visible",name:"Scout",object:{isVisible:true}}, secret={id:"secret",name:"Hidden scout",hidden:true};
  const displayed=[],ruler={show(){}},preview={document:{x:100,y:0}};
  const element=()=>({events:{},addEventListener(k,fn){this.events[k]=fn;},append(...values){this.children=values;}});
  const distance={...element(),valueAsNumber:5,setCustomValidity(){}},mode={...element(),value:"end"},moveOnly={...element(),checked:false};
  const list={replaceChildren(){displayed.length=0;},append(label){displayed.push(label);}};
  const form={elements:{namedItem:k=>({distance,mode,moveOnly})[k]},querySelector:k=>k==="[data-zone-list]"?list:{}};
  globalFor(context,"document",{createElement:element,createTextNode:value=>value});
  globalFor(context,"Hooks",{on(){},off(){}});
  globalFor(context,"game",{user:{isGM:false}});
  globalFor(context,"foundry",{applications:{api:{DialogV2:{wait(config){
    config.render(null,{element:{querySelector:()=>form}});
    assert.deepEqual(displayed.map(label=>label.children[1]),["Scout"]);
    const check=displayed[0].children[0];check.checked=false;check.events.change();
    const submit=()=>config.buttons[0].callback(null,{form});
    const request=submit();assert.deepEqual(request.excluded,["visible"]);
    assert.equal(request.selection,undefined);
    assert.deepEqual(selectedMoveTargets([actor,secret],request),[secret]);
    moveOnly.checked=true;moveOnly.events.change();
    assert.deepEqual(selectedMoveTargets([actor,secret],submit()),[]);
    return request;
  }}}}});
  const points=[{x:0,y:0,elevation:0},{x:100,y:0,elevation:0}];
  const result=await reviewMove(row,{points,scale:0.05,turn:"turn",preview,ruler,budget:60,
    mode:"end",excluded:new Set(),resolveTargets:true},()=>[actor,secret]);
  assert.equal(result.resolveTargets,true);
});
