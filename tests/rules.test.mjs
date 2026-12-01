import {test} from "node:test";
import assert from "node:assert/strict";
import {entry,within,body,presetKey,turnKey} from "../scripts/rules.mjs";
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
