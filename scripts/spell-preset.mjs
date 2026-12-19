import {ID} from "./rules.mjs";
import {t} from "./i18n.mjs";

export const PACK = "5rtw.pack-5";
const sourceId = "Rsz5RSpellData01";
const lockId = "Rsz5RSpellLock01";
const systemFields = ["level","school","properties","materials","target","range","activation","duration","uses",
  "activities","identifier","method","prepared","ability"];
const namespaces = ["dnd5e","midi-qol","midiProperties","enhanced-terrain-layer","darksheet"];
const settings = ["guardians","woodland","rain","guardiansOnCast","woodlandSaveController"];
const macroNames = ["5R-PrismaticRay-Turn","5R-SpikeGrowth-Region"];
const pick = (object, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(object,key)).map(key => [key,object[key]]));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const msg = (key, data) => t("spellPreset."+key,data);
const fail = (key, data) => { throw new Error(msg(key,data)); };
const validId = value => typeof value === "string" && /^[A-Za-z0-9]{16}$/.test(value);

export function spellRecord(item) {
  // Foundry 5.x can return undefined defaults in memory. The persisted
  // snapshot uses JSON; compare the same representation on every apply.
  const raw = JSON.parse(JSON.stringify(item.toObject()));
  const flags = pick(raw.flags ?? {},namespaces);
  if (Object.hasOwn(raw.flags?.[ID] ?? {},"config")) flags[ID] = {config:raw.flags[ID].config};
  return {
    id:item.id, system:pick(raw.system,systemFields), flags,
    effects:uniqueEffects(raw.effects.map(({_stats,...effect}) => effect))
  };
}

// Foundry merges nested objects by default. Include removals for keys absent
// from the recorded configuration, including obsolete dnd5e Activity IDs.
export function delta(before, after) {
  const changes = {};
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after,key)) changes["-="+key] = null;
  }
  for (const [key,value] of Object.entries(after)) {
    const old = before[key];
    if (object(value) && object(old)) {
      const nested = delta(old,value);
      if (Object.keys(nested).length) changes[key] = nested;
    } else if (!Object.hasOwn(before,key) || !same(old,value)) changes[key] = value;
  }
  return changes;
}

function same(a,b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v,i) => same(v,b[i]));
  if (!object(a) || !object(b)) return false;
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b,k) && same(a[k],b[k]));
}

function uniqueEffects(effects) {
  const records = new Map();
  for (const effect of effects) {
    if (!validId(effect?._id)) fail("invalid");
    if (records.has(effect._id) && !same(records.get(effect._id),effect)) fail("invalid");
    records.set(effect._id,effect);
  }
  return [...records.values()];
}

export function spellChanges(before,after) {
  const update = {};
  const system = delta(before.system,after.system);
  if (Object.keys(system).length) update.system = system;
  const flags = delta(pick(before.flags,namespaces),pick(after.flags,namespaces));
  // Removing the opt-in config must preserve unrelated runtime flags in this namespace.
  const config = delta(before.flags[ID] ?? {},after.flags[ID] ?? {});
  if (Object.keys(config).length) flags[ID] = config;
  if (Object.keys(flags).length) update.flags = flags;
  const old = new Map(before.effects.map(e => [e._id,e]));
  const target = new Set(after.effects.map(e => e._id));
  const remove = [...old.keys()].filter(id => !target.has(id));
  const create = after.effects.filter(e => !old.has(e._id));
  const edit = [];
  for (const effect of after.effects) {
    if (!old.has(effect._id)) continue;
    const patch = delta(old.get(effect._id),effect);
    if (Object.keys(patch).length) edit.push({_id:effect._id,...patch});
  }
  return {update,remove,create,edit,changed:!!(Object.keys(update).length || remove.length || create.length || edit.length)};
}

function checkSafeKeys(value) {
  if (!value || typeof value !== "object") return;
  for (const [k,v] of Object.entries(value)) {
    if (k.split(".").some(part => ["__proto__","prototype","constructor"].includes(part) || part.startsWith("-="))) fail("invalid");
    checkSafeKeys(v);
  }
}

export function validateSnapshot(data) {
  if (data?.version !== 1 || data.pack !== PACK || !Array.isArray(data.spells) || !data.spells.length ||
      !Array.isArray(data.macros) || !object(data.settings)) fail("invalid");
  checkSafeKeys(data);
  const ids = new Set();
  for (const row of data.spells) {
    if (!validId(row?.id) || ids.has(row.id) || !object(row.system) || !object(row.flags) || !Array.isArray(row.effects) ||
        Object.keys(row.system).some(k => !systemFields.includes(k)) ||
        Object.keys(row.flags).some(k => ![...namespaces,ID].includes(k)) ||
        Object.keys(row.flags[ID] ?? {}).some(k => k !== "config")) fail("invalid");
    row.effects = uniqueEffects(row.effects);
    ids.add(row.id);
  }
  if (data.macros.length !== macroNames.length || new Set(data.macros.map(m => m?.name)).size !== macroNames.length ||
      data.macros.some(m => !macroNames.includes(m.name) || (m.id !== null && (!validId(m.id) || typeof m.command !== "string")))) fail("invalid");
  if (settings.some(k => k === "woodlandSaveController" ? !["gm","player"].includes(data.settings[k]) : typeof data.settings[k] !== "boolean")) fail("invalid");
  return data;
}

async function encode(data) {
  const stream = new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return {format:1,data:btoa(binary)};
}

export async function decode(blob) {
  if (blob?.format !== 1 || typeof blob.data !== "string") fail("invalid");
  const bytes = Uint8Array.from(atob(blob.data),c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return validateSnapshot(JSON.parse(await new Response(stream).text()));
}

function packAndGM() {
  if (!game.user?.isGM) fail("gmOnly");
  const pack = game.packs.get(PACK);
  if (pack?.documentName !== "Item" || game.system.id !== "dnd5e") fail("noPack");
  return pack;
}
async function spellsIn(pack) {
  return (await pack.getDocuments()).filter(i => i.type === "spell");
}
function findMacro(name) {
  const matches = game.macros.filter(m => m.name === name);
  if (matches.length > 1 || (matches[0] && matches[0].type !== "script")) fail("macroConflict",{name});
  return matches[0];
}
function recordMacro(name) {
  const m = findMacro(name);
  return m ? {id:m.id,name,command:m.command} : {id:null,name};
}
function snapshot(items) {
  return validateSnapshot({
    version:1, pack:PACK, createdAt:new Date().toISOString(), systemVersion:game.system.version,
    spells:items.map(spellRecord).sort((a,b) => a.id.localeCompare(b.id)),
    macros:macroNames.map(recordMacro), settings:Object.fromEntries(settings.map(k => [k,game.settings.get(ID,k)]))
  });
}
function source(key="spellPreset") {
  const entries = game.journal.filter(d => d.getFlag(ID,key));
  if (entries.length > 1) fail("duplicate");
  return entries[0];
}
function lastBackup() {
  return game.journal.filter(d => d.getFlag(ID,"spellBackup")).sort((a,b) => b._stats.createdTime-a._stats.createdTime)[0];
}
async function persist(data,key,name,entry) {
  const blob = await encode(data);
  if (entry) await entry.setFlag(ID,key,blob);
  else {
    const properties = {name,ownership:{default:0},flags:{[ID]:{[key]:blob}}};
    if (key === "spellPreset" && !game.journal.has(sourceId)) properties._id = sourceId;
    entry = await JournalEntry.create(properties,{keepId:true,renderSheet:false});
  }
  if (entry.getFlag(ID,key)?.data !== blob.data) fail("verify");
  return entry;
}

function matching(items,data) {
  const documents = new Map(items.map(i => [i.id,i]));
  if (documents.size !== data.spells.length || data.spells.some(s => !documents.has(s.id))) {
    fail("mismatch",{saved:data.spells.length,current:documents.size});
  }
  return documents;
}
function macroChanges(data) {
  return data.macros.filter(row => {
    const current = findMacro(row.name);
    if (current && row.id && current.id !== row.id) fail("macroConflict",{name:row.name});
    if (!current && row.id && game.macros.has(row.id)) fail("macroConflict",{name:row.name});
    // Only remove a macro this module created when restoring a backup which had none.
    if (current && row.id === null && !current.getFlag(ID,"presetCreated")) fail("macroConflict",{name:row.name});
    return !same(recordMacro(row.name),row);
  });
}
async function writeMacro(row) {
  const current = findMacro(row.name);
  if (current && row.id === null) return current.delete();
  if (current) return current.update({command:row.command});
  return Macro.create({_id:row.id,name:row.name,type:"script",command:row.command,
    ownership:{default:1},flags:{[ID]:{presetCreated:true}}},{keepId:true,renderSheet:false});
}
async function writeSpell(item,changes) {
  if (Object.keys(changes.update).length) await item.update(changes.update);
  if (changes.remove.length) await item.deleteEmbeddedDocuments("ActiveEffect",changes.remove);
  if (changes.create.length) await item.createEmbeddedDocuments("ActiveEffect",changes.create,{keepId:true});
  if (changes.edit.length) await item.updateEmbeddedDocuments("ActiveEffect",changes.edit);
}

export async function applySnapshot(pack,items,data,{backup=true,keepMacros=false,rollback=true}={}) {
  if (!game.user.isGM || pack !== packAndGM()) fail("gmOnly");
  validateSnapshot(data);
  const documents = matching(items,data);
  const changes = data.spells.map(row => [row,spellChanges(spellRecord(documents.get(row.id)),row)]).filter(([,c]) => c.changed);
  const macros = keepMacros ? [] : macroChanges(data);
  const switches = settings.filter(k => game.settings.get(ID,k) !== data.settings[k]);
  if (!changes.length && !macros.length && !switches.length) return 0;
  const before = (backup || rollback) ? snapshot(items) : null;
  if (backup) await persist(before,"spellBackup",msg("backupName",{date:new Date().toISOString()}));
  const locked = pack.locked;
  try {
    if (changes.length && locked) await pack.configure({locked:false});
    for (const row of macros) await writeMacro(row);
    for (const [row] of changes) {
      // CompendiumCollection can replace cached documents during another read.
      let item = await pack.getDocument(row.id);
      const activities = spellRecord(item).system.activities ?? {};
      const retyped = Object.entries(row.system.activities ?? {}).filter(([key,destination]) =>
        activities[key] && activities[key].type !== destination.type);
      if (retyped.length) {
        // dnd5e keeps the old subtype's schema on an in-place type change.
        await item.update({system:{activities:Object.fromEntries(retyped.map(([key]) => ["-="+key,null]))}});
        item = await pack.getDocument(row.id);
      }
      const change = spellChanges(spellRecord(item),row);
      await writeSpell(item,change);
      item = await pack.getDocument(row.id);
      if (change.create.length) {
        // Other modules may initialize flags on createActiveEffect. Restore the recorded values after creation.
        const amendments = spellChanges(spellRecord(item),row).edit;
        if (amendments.length) await item.updateEmbeddedDocuments("ActiveEffect",amendments);
      }
      if (spellChanges(spellRecord(item),row).changed) fail("spellVerify",{name:item.name});
    }
    for (const key of switches) await game.settings.set(ID,key,data.settings[key]);
    if ((!keepMacros && macroChanges(data).length) || switches.some(k => game.settings.get(ID,k) !== data.settings[k])) fail("verify");
  } catch (error) {
    if (!rollback) throw error;
    try { await applySnapshot(pack,await spellsIn(pack),before,{backup:false,keepMacros,rollback:false}); }
    catch (rollbackError) {
      console.error(ID,rollbackError);
      fail("rollbackFailed",{reason:error.message});
    }
    fail("rolledBack",{reason:error.message});
  } finally {
    if (locked && !pack.locked) await pack.configure({locked:true});
  }
  return changes.length;
}

const confirm = (key,values) => foundry.applications.api.DialogV2.confirm({
  window:{title:msg("title")},content:"<p>"+msg(key,values)+"</p>",modal:true,rejectClose:false,
  yes:{label:msg("confirm")},no:{label:msg("cancel"),default:true}
});
let busy = false;
async function withLock(pack,callback) {
  if (game.journal.has(lockId)) fail("locked");
  const lock = await JournalEntry.create({_id:lockId,name:msg("lockName"),ownership:{default:0},
    flags:{[ID]:{spellLock:{user:game.user.id,locked:pack.locked}}}},{keepId:true,renderSheet:false});
  if (lock?.id !== lockId) fail("locked");
  try { return await callback(); }
  finally {
    // Keep a visible recovery record if restoring the pack lock failed.
    if (pack.locked === lock.getFlag(ID,"spellLock").locked) await lock.delete();
  }
}

export function factorySnapshot(file,ItemClass) {
  if (file?.kind !== "5rtw-factory-items" || file.pack !== PACK || !Array.isArray(file.items) || !file.items.length) fail("invalid");
  checkSafeKeys(file.items);
  const spells = file.items.map(raw => {
    if (raw?.type !== "spell" || !validId(raw._id)) fail("invalid");
    // Construct an in-memory Item so dnd5e migrates the original schema to the installed version.
    return spellRecord(new ItemClass(raw,{strict:true}));
  });
  return validateSnapshot({version:1,pack:PACK,createdAt:new Date().toISOString(),systemVersion:game.system.version,
    spells,macros:macroNames.map(name => ({name,id:null})),
    settings:Object.fromEntries(settings.map(k => [k,game.settings.settings.get(ID+"."+k).default]))});
}

async function importFile(pack) {
  const file = await foundry.applications.api.DialogV2.prompt({window:{title:msg("import")},
    content:'<label>'+msg("selectFile")+'<input type="file" name="preset" accept=".json,application/json" required></label>',
    ok:{label:msg("openFile"),callback:(_event,button) => button.form.elements.preset.files[0]},rejectClose:false});
  if (!file) return;
  const json = JSON.parse(await file.text());
  const factory = json.kind === "5rtw-factory-items" || json.kind === "factory";
  const data = json.kind === "5rtw-factory-items" ? factorySnapshot(json,getDocumentClass("Item")) : await decode(json);
  matching(await spellsIn(pack),data);
  if (!await confirm(factory ? "importFactory" : "importPreset",{n:data.spells.length})) return;
  const key = factory ? "spellFactory" : "spellPreset";
  await withLock(pack,() => persist(data,key,msg(factory ? "factoryName" : "sourceName"),source(key)));
  ui.notifications.info(msg("saved"));
}

export async function operate(action,approvedBlob) {
  if (busy) return;
  busy = true;
  try {
    const pack = packAndGM();
    if (action === "import") return await importFile(pack);
    if (action === "export") {
      const data = source()?.getFlag(ID,"spellPreset");
      if (!data) fail("noSource");
      foundry.utils.saveDataToFile(JSON.stringify({...data,kind:"preset"}),"application/json","5R-2024-GM-preset.json");
      return;
    }
    if (action === "unlock") {
      const lock = game.journal.get(lockId);
      const state = lock?.getFlag(ID,"spellLock");
      if (!state || (state.user !== game.user.id && game.users.get(state.user)?.active)) fail("locked");
      if (!await confirm("confirmUnlock")) return;
      if (state.locked && !pack.locked) await pack.configure({locked:true});
      await lock.delete();
      return;
    }
    const factory = action === "factory";
    const key = factory ? "spellFactory" : action === "restore" ? "spellBackup" : "spellPreset";
    const entry = action === "restore" ? lastBackup() : source(key);
    if (action === "save") {
      const items = await spellsIn(pack);
      if (!await confirm("confirmSave",{n:items.length})) return;
      await withLock(pack,async () => persist(snapshot(await spellsIn(pack)),"spellPreset",msg("sourceName"),source()));
      ui.notifications.info(msg("saved"));
      return;
    }
    if (!entry) fail(factory ? "noFactory" : action === "restore" ? "noBackup" : "noSource");
    const blob = entry.getFlag(ID,key);
    const data = await decode(blob);
    matching(await spellsIn(pack),data);
    if (approvedBlob !== undefined) {
      if (approvedBlob !== blob.data) fail("changed");
    } else if (!await confirm(factory ? "confirmFactory" : action === "restore" ? "confirmRestore" : "confirmApply",{n:data.spells.length})) return;
    const changed = await withLock(pack,async () => {
      if (entry.getFlag(ID,key)?.data !== blob.data) fail("changed");
      return applySnapshot(pack,await spellsIn(pack),data,{backup:action !== "restore",keepMacros:factory});
    });
    ui.notifications.info(msg(factory ? "factoryDone" : "done",{n:data.spells.length,changed}));
  } catch (error) {
    console.error(ID,error);
    ui.notifications.error(error.message);
  } finally { busy = false; }
}

export function registerSpellPresetMenu() {
  const Dialog = foundry.applications.api.DialogV2;
  class PresetMenu extends Dialog {
    constructor() {
      const blob = source()?.getFlag(ID,"spellPreset");
      const count = game.packs.get(PACK)?.index.filter(i => i.type === "spell").length ?? 0;
      const buttons = [{action:"cancel",label:msg("cancel"),default:true}];
      if (blob && count) buttons.push({action:"apply",label:msg("apply"),callback:() => operate("apply",blob.data)});
      buttons.push({action:"factory",label:msg("factory"),callback:() => operate("factory")});
      buttons.push({action:"manage",label:msg("manage"),callback:() => new ManageMenu().render(true)});
      super({window:{title:msg("title")},content:"<p>"+(blob ? msg("confirmApply",{n:count}) : msg("noSource"))+"</p>",
        position:{width:550},buttons});
    }
  }
  class ManageMenu extends Dialog {
    constructor() {
      const actions = ["save","import"];
      if (source()) actions.push("export");
      if (lastBackup()) actions.push("restore");
      if (game.journal.get(lockId)?.getFlag(ID,"spellLock")) actions.push("unlock");
      super({window:{title:msg("manage")},content:"<p>"+msg("hint")+"</p>",position:{width:530},
        buttons:[{action:"cancel",label:msg("cancel"),default:true},...actions.map(action => ({
          action,label:msg(action),callback:() => operate(action)
        }))]});
    }
  }
  game.settings.registerMenu(ID,"spellPreset",{
    get name() { return msg("title"); },get label() { return msg("open"); },get hint() { return msg("summary"); },
    icon:"fa-solid fa-book-open",restricted:true,type:PresetMenu
  });
}
