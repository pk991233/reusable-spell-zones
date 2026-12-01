import {test} from "node:test";
import assert from "node:assert/strict";
import {confirmWoodlandSave,setupInterface} from "../scripts/interface.mjs";
import {ID,entry,within,body,sourceBody,presetKey,turnKey} from "../scripts/rules.mjs";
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
