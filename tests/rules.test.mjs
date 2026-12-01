import {test} from "node:test";
import assert from "node:assert/strict";
import {confirmWoodlandSave,setupInterface} from "../scripts/interface.mjs";
import {ID,entry,within,body,sourceBody,presetKey,turnKey,configFor,PRESETS} from "../scripts/rules.mjs";
import {movementError,templatePoint} from "../scripts/templates.mjs";
import {installZoneAttacks} from "../scripts/zone-attacks.mjs";
const point=(x,y=0,z=0)=>({x,y,z,rx:0,ry:0});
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
test("a template move checks 3D distance, caster turn and available action",()=>{
  const state={combatantId:"caster",round:2,turn:0};
  const combat={id:"fight",...state,current:state,combatant:{token:{uuid:"token"}}};
  const zone={sourceUuid:"token",castTurn:{combatId:"fight",round:1,turn:0},moveAction:true,moveRange:60};
  const move=(to,opts={})=>movementError({...zone,...opts.zone},point(0),to,opts.combat??combat,opts.previous,opts.used);
  assert.equal(move(point(60)),undefined);
  assert.ok(move(point(60,0,1)));
  assert.ok(move(point(5),{combat:{...combat,round:1}}));
  assert.ok(move(point(5),{combat:{...combat,combatant:{token:{uuid:"other"}}}}));
  assert.ok(move(point(5),{used:true}));
  assert.ok(move(point(5),{previous:turnKey(combat,state)}));
  assert.equal(move(point(5),{zone:{moveAction:false},used:true}),undefined);
  assert.equal(move(point(100),{zone:{moveRange:0}}),undefined);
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

test("woodland sends one confirmation to the current world setting's recipient", async t => {
  const gm = {id:"gm",isGM:true,active:true};
  const secondGM = {id:"secondGM",isGM:true,active:true};
  const owner = {id:"owner",active:true}, caster = {id:"caster",active:true};
  const users = [secondGM, {id:"observer",active:true}, owner, caster, gm];
  users.activeGM = gm;
  users.get = id => users.find(user => user.id === id);
  const owners = new Set([owner,caster]);
  const source = {name:"Druid", actor:{testUserPermission:(user,level)=>level==="OWNER" && owners.has(user)}};
  const zone = {name:"Woodland",userId:caster.id}, target = {name:"Scout"};
  const requests = [], settings = new Map();
  let response = true;
  globalThis.game = {users, settings:{
    register:(id,key,data)=>settings.set(id+"."+key,{...data,value:data.default}),
    get:(id,key)=>settings.get(id+"."+key).value
  }};
  globalThis.Hooks = {on(){}};
  globalThis.foundry = {applications:{api:{DialogV2:{query:async user => {
    requests.push(user);
    return response;
  }}}}};
  t.after(()=>{delete globalThis.game; delete globalThis.Hooks; delete globalThis.foundry;});

  setupInterface(()=>{});
  const setting = settings.get(ID+".woodlandSaveController");
  assert.equal(setting.scope,"world");
  assert.equal(setting.default,"gm");
  assert.equal(setting.restricted,true);
  async function expectPrompt(recipient) {
    assert.equal(await confirmWoodlandSave(zone,source,target),response===true);
    assert.deepEqual(requests.splice(0),[recipient]);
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
