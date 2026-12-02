import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import "./locale-fixture.mjs";
import {t, registerTranslations, translationInfo, translationCredit} from "../scripts/i18n.mjs";
import {PRESETS} from "../scripts/rules.mjs";

test("all three shipped Foundry catalogs contain the same keys and named placeholders",async()=>{
  function entries(node,parent=""){
    const pairs=[];
    for(const [key,value] of Object.entries(node)){
      const name=parent ? parent+"."+key : key;
      if(typeof value==="string"){
        assert.ok(value.trim(),name);
        pairs.push([name,[...value.matchAll(/\{(\w+)\}/g)].map(match=>match[1]).sort()]);
      } else pairs.push(...entries(value,name));
    }
    return pairs.sort(([a],[b])=>a.localeCompare(b));
  }
  const catalogs=await Promise.all(["zh-tw","zh-cn","en"].map(async lang=>{
    const url=new URL("../scripts/locales/"+lang+".json",import.meta.url);
    const json=JSON.parse(await readFile(url,"utf8"));
    return entries(json.RSZBase[lang]);
  }));
  assert.ok(catalogs[0].length);
  assert.deepEqual(catalogs[1],catalogs[0]);
  assert.deepEqual(catalogs[2],catalogs[0]);
});

function useClient(context, lang, translations={}) {
  const previous=globalThis.game;
  globalThis.game={i18n:{lang,translations}};
  context.after(()=>{
    if(previous===undefined) delete globalThis.game;
    else globalThis.game=previous;
  });
  return game.i18n;
}

test("the client language selects translated labels and runtime spell names",context=>{
  const i18n=useClient(context,"en");
  for(const [locale,save,source] of [
    ["en","Save","ai"], ["en-US","Save","ai"],
    ["cn","保存","ai"], ["zh-CN","保存","ai"], ["zh-Hans","保存","ai"],
    ["zh-TW","儲存","original"], ["zh-Hant","儲存","original"],
    ["de-DE","Save","ai"], [undefined,"儲存","original"]
  ]){
    i18n.lang=locale;
    assert.equal(t("ui.save"),save,locale);
    assert.equal(translationInfo("ui.save").source,source,locale);
  }
  i18n.lang="en";
  assert.equal(PRESETS.guardians.name,"Spirit Guardians");
  assert.match(translationCredit(),/AI/i);
  i18n.lang="zh-TW";
  assert.equal(PRESETS.guardians.name,"靈體守衛");
  i18n.lang="zh-CN";
  assert.match(translationCredit(),/AI/);
  assert.equal(t("ui.preset2024",{name:"月光"}),"自动结算 · 月光（2024）");
  assert.equal(t("ui.preset2024",{name:"Moonlight"},"en"),"Automate Moonlight (2024)");
});

test("a partial contributor dictionary overrides only its keys and its own language",context=>{
  const i18n=useClient(context,"zh-CN");
  registerTranslations("zh-CN",{ui:{save:"存档"}},{author:"翻译小组"});
  registerTranslations("zh-CN",{"move.ConfirmTitle":"{name}，是否移动？"},{author:"翻译小组"});
  assert.equal(t("ui.save"),"存档");
  const entry=translationInfo("ui.save");
  assert.equal(entry.source,"community");
  assert.equal(entry.author,"翻译小组");
  assert.equal(t("move.ConfirmTitle",{name:"$& {zone}"}),"$& {zone}，是否移动？");
  assert.equal(t("ui.gm"),"DM 控管");
  assert.equal(translationInfo("ui.gm").source,"ai");
  assert.match(translationCredit(), /社区翻译.*AI 翻译.*翻译小组/);
  i18n.lang="en";
  assert.equal(t("ui.save"),"Save");
  assert.equal(translationInfo("ui.save").source,"ai");
  i18n.lang="zh-TW";
  assert.equal(t("ui.save"),"儲存");
  assert.equal(translationInfo("ui.save").source,"original");
});

test("Foundry language packs can supply one label and leave the rest to the AI catalog",context=>{
  const dictionary={RSZCommunity:{ui:{gm:"Ask the Game Master",save:"  "}}};
  useClient(context,"en",dictionary);
  assert.equal(t("ui.gm"),"Ask the Game Master");
  assert.equal(translationInfo("ui.gm").source,"community");
  assert.equal(t("ui.gm",{},"zh-CN"),"DM 控管");
  assert.equal(t("ui.save"),"Save");
  assert.equal(translationInfo("ui.save").source,"ai");
});

test("the current native catalog and a partial native community pack take priority over Foundry's English fallback",async context=>{
  const native=JSON.parse(await readFile(new URL("../scripts/locales/zh-cn.json",import.meta.url),"utf8"));
  native.RSZBase["zh-cn"].move.ActionUsed="施法者已在本回合使用动作。";
  native.RSZCommunity={move:{Continue:"继续前进"}};
  const i18n=useClient(context,"cn",native);
  i18n._fallback={RSZCommunity:{move:{ActionUsed:"English fallback"}}};
  assert.equal(t("move.Continue"),"继续前进");
  assert.equal(translationInfo("move.Continue").source,"community");
  assert.equal(t("move.ActionUsed"),"施法者已在本回合使用动作。");
  assert.equal(translationInfo("move.ActionUsed").source,"ai");
});

test("a complete community translation credits its author without labeling their work as AI",async context=>{
  const file=JSON.parse(await readFile(new URL("../scripts/locales/en.json",import.meta.url),"utf8"));
  const {Credit,...messages}=file.RSZBase.en;
  useClient(context,"en-AU");
  registerTranslations("en-AU",messages,{author:"Alice"});
  assert.equal(translationInfo("zone.RainOfFire").source,"community");
  assert.equal(translationCredit(),"Community translation (Alice)");
});
