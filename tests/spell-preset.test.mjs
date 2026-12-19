import {test} from "node:test";
import assert from "node:assert/strict";
import "./locale-fixture.mjs";
import {ID} from "../scripts/rules.mjs";
import {PACK,spellRecord,spellChanges,validateSnapshot,decode,applySnapshot,operate,registerSpellPresetMenu} from "../scripts/spell-preset.mjs";

function world(ctx) {
  const settings={guardians:true,woodland:true,rain:true,guardiansOnCast:true,woodlandSaveController:"gm"};
  const raw={system:{activities:{old:{damage:{parts:[1]}}},level:1,description:{value:"private"}},
    flags:{[ID]:{config:{mode:"custom"},lastExempt:[1]},other:{v:1}},effects:[{_id:"Effect0000000001",name:"Old"}]};
  function patch(o,p) {
    for(const [k,v] of Object.entries(p)){
      if(k.startsWith("-=")) delete o[k.slice(2)];
      else if(v && typeof v==="object" && !Array.isArray(v) && o[k] && typeof o[k]==="object") patch(o[k],v);
      else o[k]=structuredClone(v);
    }
  }
  const log=[], errors=[], notices=[], answers=[], menus=new Map();
  const spell={id:"Spell00000000001",type:"spell",name:"Test",toObject:()=>structuredClone(raw),
    update:async p=>{assert.equal(pack.locked,false);patch(raw,p);log.push("item");},
    deleteEmbeddedDocuments:async(_,a)=>{raw.effects=raw.effects.filter(e=>!a.includes(e._id));},
    createEmbeddedDocuments:async(_,a)=>{raw.effects.push(...structuredClone(a));},
    updateEmbeddedDocuments:async(_,a)=>{for(const e of a)patch(raw.effects.find(x=>x._id===e._id),e);}};
  const pack={documentName:"Item",locked:true,index:[{type:"spell"}],getDocuments:async()=>[spell,{type:"weapon"}],getDocument:async id=>id===spell.id?spell:null,
    configure:async({locked})=>{log.push("lock:"+locked);pack.locked=locked;}};
  const journals=new Map();
  journals.filter=fn=>[...journals.values()].filter(fn);
  const macros=new Map();
  macros.filter=fn=>[...macros.values()].filter(fn);
  const game={user:{id:"gm",isGM:true},system:{id:"dnd5e",version:"5.0.0"},packs:new Map([[PACK,pack]]),journal:journals,macros,
    settings:{get:(_,k)=>settings[k],set:async(_,k,v)=>settings[k]=v,registerMenu:(_,k,m)=>menus.set(k,m)}};
  class Dialog {
    constructor(options){this.options=options;}
    static confirm=async options=>{log.push("confirm");assert.equal(options.no.default,true);return answers.shift()??false;};
  }
  const JournalEntry={create:async data=>{
    const id=data._id??("backup"+journals.size);
    assert.ok(!journals.has(id));assert.equal(data.ownership.default,0);
    const d={id,_stats:{createdTime:Date.now()},getFlag:(ns,k)=>data.flags[ns][k],
      setFlag:async(ns,k,v)=>data.flags[ns][k]=v,delete:async()=>journals.delete(id)};
    journals.set(id,d);log.push("journal");return d;
  }};
  const globals={game,JournalEntry,foundry:{applications:{api:{DialogV2:Dialog}}},ui:{notifications:{
    error:m=>errors.push(m),info:m=>notices.push(m)}}};
  for(const [key,value] of Object.entries(globals)){
    const prev=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
    ctx.after(()=>prev?Object.defineProperty(globalThis,key,prev):delete globalThis[key]);
  }
  return {raw,pack,game,spell,settings,answers,log,errors,menus,journals};
}

test("capturing and applying through the settings menu restores stable activity/effect IDs and preserves unrelated data",async ctx=>{
  const w=world(ctx);
  registerSpellPresetMenu();
  const menu=w.menus.get("spellPreset");
  assert.equal(menu.restricted,true);
  assert.equal(w.log.length,0);
  w.answers.push(true);
  await operate("save");
  const blob=w.journals.get("Rsz5RSpellData01").getFlag(ID,"spellPreset");
  const saved=await decode(blob);
  assert.equal(saved.spells.length,1);
  assert.equal(saved.spells[0].system.description,undefined);
  assert.deepEqual(saved.spells[0].flags[ID],{config:{mode:"custom"}});
  w.raw.system.activities={new:{damage:{parts:[9]}}};
  w.raw.effects=[{_id:"Effect0000000002",name:"Extra"}];
  w.raw.flags[ID].config={mode:"off",stale:true};
  w.raw.flags[ID].lastExempt=[5];
  w.raw.system.description.value="Updated by GM";
  w.settings.rain=false;
  const cancelled=new menu.type();
  assert.equal(cancelled.options.buttons.find(b=>b.default).action,"cancel");
  assert.match(cancelled.options.content,/1/);
  assert.equal(w.log.includes("item"),false);
  const clickApply=()=>new menu.type().options.buttons.find(b=>b.action==="apply").callback();
  await clickApply();
  assert.deepEqual(w.errors,[]);
  assert.equal(w.settings.rain,true);
  assert.deepEqual(w.raw.system.activities,{old:{damage:{parts:[1]}}});
  assert.deepEqual(w.raw.flags[ID],{config:{mode:"custom"},lastExempt:[5]});
  assert.equal(w.raw.system.description.value,"Updated by GM");
  assert.deepEqual(w.raw.effects,[{_id:"Effect0000000001",name:"Old"}]);
  assert.equal(w.pack.locked,true);
  await clickApply();
  assert.equal(w.log.filter(x=>x==="item").length,1);
  assert.equal(w.journals.filter(d=>d.getFlag(ID,"spellBackup")).length,1);
  w.answers.push(true);
  await operate("restore");
  assert.deepEqual(w.raw.system.activities,{new:{damage:{parts:[9]}}});
  assert.equal(w.raw.effects[0]._id,"Effect0000000002");
  assert.equal(w.settings.rain,false);
});

test("cancel, close, player access and a mismatched compendium cannot write spells or backups",async ctx=>{
  const w=world(ctx);
  await operate("save");
  assert.equal(w.journals.size,0);
  w.answers.push(true);await operate("save");
  await operate("apply");
  assert.equal(w.journals.size,1);
  w.game.user.isGM=false;
  await operate("apply");
  w.game.user.isGM=true;
  w.spell.id="Other00000000001";
  await operate("apply");
  assert.equal(w.errors.length,2);
  assert.equal(w.log.includes("item"),false);
  assert.equal(w.journals.size,1);
});

test("an interrupted spell write rolls back the original state and relocks the pack",async ctx=>{
  const w=world(ctx);
  w.answers.push(true);await operate("save");
  w.raw.system.level=3;
  w.raw.effects=[];
  w.spell.createEmbeddedDocuments=async()=>{throw Error("test failure");};
  w.answers.push(true);await operate("apply");
  assert.equal(w.raw.system.level,3);
  assert.deepEqual(w.raw.effects,[]);
  assert.equal(w.errors.length,1);
  assert.equal(w.pack.locked,true);
  assert.equal(w.journals.filter(d=>d.getFlag(ID,"spellBackup")).length,1);
});

test("reordering effect documents is idempotent and invalid snapshots are rejected",ctx=>{
  const w=world(ctx);
  const a=spellRecord(w.spell);
  a.effects.push({_id:"Effect0000000002",name:"Two"});
  const b=structuredClone(a);b.effects.reverse();
  assert.equal(spellChanges(a,b).changed,false);
  const data={version:1,pack:PACK,spells:[a,a],settings:w.settings,macros:[]};
  assert.throws(()=>validateSnapshot(data));
});

test("an original compendium reset preserves world macros, GM preset and an undo point",async ctx=>{
  const w=world(ctx);
  w.answers.push(true);await operate("save");
  const preset=w.journals.get("Rsz5RSpellData01").getFlag(ID,"spellPreset");
  const original=await decode(preset);
  original.spells[0].system.activities={original:{type:"save"}};
  original.spells[0].flags={};
  const macro={name:"5R-PrismaticRay-Turn",type:"script",id:"ExistingMacro001",command:"return 42"};
  w.game.macros.set(macro.id,macro);
  await applySnapshot(w.pack,[w.spell],original,{keepMacros:true});
  assert.deepEqual(w.raw.system.activities,{original:{type:"save"}});
  assert.deepEqual(w.raw.flags[ID],{lastExempt:[1]});
  assert.equal(w.game.macros.get(macro.id),macro);
  assert.equal(w.journals.get("Rsz5RSpellData01").getFlag(ID,"spellPreset").data,preset.data);
  w.answers.push(true);await operate("restore");
  assert.deepEqual(w.raw.system.activities,{old:{damage:{parts:[1]}}});
  assert.equal(w.game.macros.get(macro.id),macro);
});

test("identical legacy effect references coalesce and conflicting IDs are refused",ctx=>{
  const w=world(ctx);
  w.raw.effects.push(structuredClone(w.raw.effects[0]));
  w.raw.system.activities.old.unsetDefault=undefined;
  const record=spellRecord(w.spell);
  assert.equal(record.effects.length,1);
  assert.equal(Object.hasOwn(record.system.activities.old,"unsetDefault"),false);
  w.raw.effects[1].name="Conflicting definition";
  assert.throws(()=>spellRecord(w.spell));
});
