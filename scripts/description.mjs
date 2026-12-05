import {t} from "./i18n.mjs";

// Normalize only the parser's vocabulary. Item descriptions are never rewritten.
const chineseVariants = {
  个:"個", 两:"兩", 为:"為", 于:"於", 仅:"僅", 优:"優", 伤:"傷", 体:"體", 内:"內", 冻:"凍",
  减:"減", 动:"動", 区:"區", 圆:"圓", 场:"場", 对:"對", 将:"將", 开:"開", 强:"強", 径:"徑",
  战:"戰", 斗:"鬥", 扩:"擴", 扫:"掃", 择:"擇", 挥:"揮", 击:"擊", 数:"數", 无:"無", 时:"時",
  术:"術", 来:"來", 标:"標", 灵:"靈", 点:"點", 环:"環", 电:"電", 结:"結", 终:"終", 续:"續",
  见:"見", 让:"讓", 该:"該", 质:"質", 费:"費", 赠:"贈", 辐:"輻", 过:"過", 进:"進", 这:"這",
  选:"選", 钝:"鈍", 钟:"鐘", 闪:"閃", 间:"間", 随:"隨", 难:"難", 额:"額", 鸣:"鳴", 范:"範",
  围:"圍", 离:"離", 轮:"輪", 蚀:"蝕", 锥:"錐", 现:"現", 专:"專", 长:"長", 盖:"蓋", 话:"話",
  响:"響", 当:"當", 着:"著", 采:"採", 势:"勢", 则:"則", 发:"發"
};

// Each match corresponds to a setting the zone engine can actually execute.
const distance = String.raw`(\d+(?:\.\d+)?)\s*[-‐‑–]?\s*(?:英[尺呎]|呎|尺|feet\b|foot\b|ft\b)`;
const match = (text, pattern) => text.match(new RegExp(pattern, "iu"));
const measure = (text, ...patterns) => {
  for (const pattern of patterns) {
    const result = match(text, pattern);
    if (result && Number(result[1]) > 0) return Number(result[1]);
  }
};
const abilities = {str:"力量|strength",dex:"敏捷|dexterity",con:"體質|constitution",int:"智力|intelligence",wis:"感知|睿知|wisdom",cha:"魅力|charisma"};
const types = {acid:"強酸|酸蝕|acid",bludgeoning:"鈍擊|鈍器|bludgeoning",cold:"寒冷|冰冷|冷凍|cold",fire:"火焰|火燄|fire",
  force:"力場|force",lightning:"閃電|lightning",necrotic:"黯蝕|死靈|暗蝕|necrotic",piercing:"穿刺|piercing",
  poison:"毒素|毒性|poison",psychic:"心靈|精神|psychic",radiant:"光耀|輻射|radiant",slashing:"揮砍|劈砍|slashing",thunder:"雷鳴|雷霆|thunder"};
const outcomes = {
  sweep: /(?:範圍|區域|擴散|靈體|圓柱|光環)[^。.!?\n]{0,20}?(?:移動?至|移到|移入|掃過|進入|覆蓋)(?:某個|一個|其他|該)?生物|(?:area|aura|emanation|cylinder|sphere) (?:moves? into|enters?|sweeps? over) (?:a |the |another )?creature/i,
  enter: /(?:生物|目標|牠|它|其)[^。.!?\n]{0,14}?(?:首次|第一次)?(?:進入|進到|移進|移入|踏入)(?:該|此|其|這個|法術的)?(?:範圍|區域|其中|圓柱|光環|擴散)|(?:creature|target|it) (?:first |also )?(?:enters?|moves? into) (?:it\b|the|this|that|your|an? )/i,
  end: /(?:在|於)(?:其|此|區域|範圍|光環|圓柱|擴散|該區域|該範圍)(?:中|內|之內)?(?:結束|結束了)(?:自己的|其|牠的|它的|該生物的)?回合|回合結束時[^。.!?\n]{0,15}(?:區域|範圍|其中)|ends? (?:its|their|the creature's) turn (?:there|in|inside|within)/i,
  appear: /(?:區域|範圍|圓柱|光環|擴散)(?:首次)?(?:出現|形成|生成|建立)時|(?:當|在)你施放(?:此|本|這個)法術時[^。.!?\n]{0,28}(?:生物|豁免|傷害)|when (?:the |this )?(?:area|cylinder|sphere|emanation|aura) (?:first )?(?:appears|forms)|when you cast (?:this|the) spell[^.!?\n]{0,85}(?:creature|saving throw|damage)/i
};
const han = "零一二三四五六七八九";
function numeral(s) {
  let value=0, digit=0;
  for(const c of s.replace(/兩/g,"二")) {
    if(c==="十" || c==="百") {value+=(digit||1)*(c==="百"?100:10);digit=0;}
    else digit=han.indexOf(c);
  }
  return value+digit;
}
export function plainDescription(html) {
  const template=document.createElement("template");
  template.innerHTML=String(html??"");
  const content=template.content;
  for(const el of content.querySelectorAll("script,style")) el.remove();
  for(const el of content.querySelectorAll("br")) el.replaceWith("\n");
  for(const el of content.querySelectorAll("p,div,li,tr,h1,h2,h3,h4")) el.append("\n");
  return content.textContent.trim();
}
function unpackRolls(text) {
  return text.replace(/\[\[\/(save|damage)\s+([^\]]+)\]\](?:\{([^}]+)\})?/gi,(original,kind,args,label)=>{
    if(kind.toLowerCase()==="save") {
      const ability=args.match(/\b(?:ability=)?(str|dex|con|int|wis|cha)\b/i)?.[1].toLowerCase();
      const dc=args.match(/\bdc=(\d+)\b/i)?.[1];
      if(ability) return [dc && "DC "+dc,abilities[ability].split("|")[0]+"豁免"].filter(Boolean).join(" ");
    } else {
      const roll=args.match(/^\s*(\d+d\d+)\s+(?:type=)?([a-z]+)(?:\s|$)/i);
      if(roll && types[roll[2].toLowerCase()]) return roll[1]+" "+roll[2];
    }
    return label??original;
  });
}
function damageIn(text) {
  const found=[];
  for(const [type,words] of Object.entries(types)) {
    const re=new RegExp(String.raw`(\d{1,2})\s*d\s*(4|6|8|10|12|20)\s*(?:點|points? of)?\s*(?:${words})(?:\s*(?:傷害|damage))?`,"igu");
    for(const m of text.matchAll(re)) found.push({type,number:Number(m[1]),denomination:Number(m[2])});
  }
  return found;
}
export function inferDescription(input) {
  const normalized=String(input??"").normalize("NFKC").replace(/[\u3400-\u9fff]/g, char=>chineseVariants[char]??char);
  const text=unpackRolls(normalized).replace(/[’‘]/g,"'")
    .replace(/[零一二三四五六七八九十百兩]+(?=\s*(?:英[尺呎]|[呎尺次]|分鐘|小時|輪))/g,n=>String(numeral(n)));
  const notes=[], fields={events:[]};
  const radius=measure(text,`(?:半徑(?:為|是)?|radius(?: of)?)\\s*:?\\s*${distance}`,`${distance}\\s*[-‐‑–]?\\s*(?:radius|半徑|emanation|擴散|光環|範圍跟)`);
  if(radius) fields.radius=radius;
  const height=measure(text,`(?:高(?:度)?(?:為)?|height (?:of )?)\\s*${distance}`,`${distance}\\s*[-‐‑–]?\\s*(?:high|tall|高)`);
  const moving=/(?:使|將|讓|移動)(?:該|此|這個)?(?:圓柱|球體|區域|模板|範圍)[^。.!?\n]{0,12}移動|(?:移動|移動此|移動該)(?:圓柱|球體|區域|模板|範圍)|(?:move|relocate) (?:the |this |that )?(?:area|cylinder|sphere|cloud|zone|template)/i.test(text);
  const follow=/(?:跟隨|隨著|隨)(?:來源|施法者|你|使用者)[^。.!?\n]{0,5}移動|以(?:你|自身|自己|施法者)為中心|源自(?:你|自身)|emanation (?:originating|that originates) from you|centered on (?:you|yourself)|moves? with you|以自身為源點|以你為源點|自身\s*[(（][^)]*(?:擴散|光環)|self\s*\([^)]*emanation/i.test(text);
  const fixed=/(?:以|選擇|指定)[^。.!?\n]{0,20}(?:一點|一個點|一個位置|地點)|(?:centered on|at|choose) (?:a|one) point|固定(?:位置|範圍)/i.test(text);
  if(moving) fields.anchor="template";
  else if(follow || /跟著(?:你|施法者|來源)|emanation (?:around|surrounding) you|(?:你|自身)(?:周圍|周遭)[^。\n]{0,20}(?:擴散|光環)/i.test(text)) fields.anchor="follow";
  else if(fixed) fields.anchor="fixed";
  if(height) fields.height=height;
  const placement=measure(text,`(?:施法距離|射程|(?:spell )?range)\\s*[:：]?\\s*${distance}`,`(?:a point within|距離你)\\s*${distance}`);
  if(placement) fields.placementRange=placement;
  const movingClause=text.split(/[。!?\n]|\.(?=\s+[A-Z])/).find(s=>moving && /(?:移動.{0,8}(?:最多|至多|上限|\d)|(?:move|relocate).{0,60}(?:up to|feet|foot))/i.test(s))??"";
  const move=measure(movingClause,`(?:移動(?:最多|至多|上限為)?|up to)\\s*${distance}`,`(?:move|relocate) [^.;]{0,45}?\\s${distance}`);
  if(move) fields.moveRange=move;
  fields.moveAction=moving && /魔法動作|(?:採取|使用|消耗|花費)(?:一個|你的)?動作|(?:a|an|your) (?:magic )?action/i.test(movingClause) && !/附贈動作|bonus action/i.test(movingClause);
  for(const [key,pattern] of Object.entries(outcomes)) if(pattern.test(text)) fields.events.push(key);
  if(moving && /(?:只|僅)(?:對|在|判定)?(?:移動)?終點(?:的|內的)?(?:目標|生物)|(?:only creatures (?:at|in) (?:its|the) final (?:position|area)|at the destination only)/i.test(text)) {
    fields.moveMode="end";
    if(!fields.events.includes("sweep")) fields.events.push("sweep");
  }
  const limit=text.match(/(?:每(?:個)?回合|同一回合)(?:[^。.!?\n]{0,28}?(?:僅|只|最多|至多|限)[^。.!?\n]{0,18}?)?\s*(\d+)\s*次|(?:once|twice) (?:per|on (?:a|each)) turn|(\d+) times? per turn/i);
  if(limit) fields.limit=Number(limit[1]??limit[2]??(/twice/i.test(limit[0])?2:1));
  const unsupportedShape=/錐形|立方體|正方體|cube\b|cone\b|\bline of\b/i.test(text);
  if(unsupportedShape){delete fields.radius;notes.push(t("zone.UnsupportedShape"));}
  if(/回合開始|starts? (?:its|their) turn/i.test(text)) notes.push(t("zone.TurnStartUnsupported"));
  if(!fields.anchor) notes.push(t("zone.ChooseCenter"));
  if(!fields.radius) notes.push(t("zone.EnterRadius"));
  if(!fields.events.length) notes.push(t("zone.ChooseTrigger"));
  if(!fields.limit) notes.push(t("zone.CheckTurnLimit"));
  const durationMatch=text.match(/(?:持續時間|專注|最長|duration|concentration|up to)\s*[:：,，]?\s*(?:專注[,，、]?\s*|concentration,?\s*)?(?:最長\s*|up to\s*)?(\d+)\s*(分鐘|小時|輪|回合|minutes?|hours?|rounds?)/i);
  const concentration=/專注|concentration/i.test(text) && !/無需專注|不(?:需(?:要)?)?專注|without concentration|no concentration/i.test(text);
  const duration=durationMatch?{value:durationMatch[1],units:/分鐘|minute/i.test(durationMatch[2])?"minute":/小時|hour/i.test(durationMatch[2])?"hour":"round",concentration}:null;
  const save=Object.entries(abilities).filter(([,name])=>match(text,`(?:${name})\\s*(?:豁免|saving throw|save\\b)`));
  const sentences=text.split(/[。!?\n;；]|\.(?=\s|$)/).filter(Boolean);
  const rider=sentences.find(s=>/若命中|命中時|on (?:a )?hit/i.test(s) && /額外|extra|additional/i.test(s));
  const attackLine=sentences.find(s=>/(?:法術|武器)?攻擊[^。]{0,25}優勢|advantage on [^.;]{0,30}attack rolls?/i.test(s) && /區域|範圍|圓柱|其中|area|sphere|cylinder|inside|within/i.test(s));
  const placed=fields.anchor==="template" || fields.anchor==="fixed";
  if(attackLine && placed) {
    fields.attackAdvantage=true;
    fields.attackKind=/法術攻擊|spell attack/i.test(attackLine)?"spell":/武器攻擊|weapon attack/i.test(attackLine)?"weapon":"all";
    const [extra]=damageIn(rider??"");
    if(extra){fields.hitDice=`${extra.number}d${extra.denomination}`;fields.hitType=extra.type;}
  }
  if((rider || attackLine) && (!attackLine || !placed)) notes.push(t("zone.CheckAttackSettings"));
  const scaling=sentences.filter(s=>/每高於|每升|每高一環|for each spell slot level|for each slot level/i.test(s));
  const main=sentences.filter(s=>s!==rider && !scaling.includes(s)).join(" ");
  const parts=damageIn(main);
  const diceExpressions=main.match(/\d+\s*d\s*\d+/gi)??[];
  const simpleDamage=parts.length===1 && diceExpressions.length===1 && !/\d+\s*d\s*\d+\s*[+-]/i.test(main);
  const ability=save.length===1?save[0][0]:null;
  const half=/成功(?:時|則|的話)?[^。.!?\n]{0,14}(?:減半|半數|一半|半傷)|\bhalf (?:as much(?: damage)?|damage) on a success(?:ful(?: (?:save|one|saving throw))?)?\b|\bon a success(?:ful (?:save|saving throw|one))?\b[^.!?\n;]{0,55}\bhalf (?:as much(?: damage)?|the damage|damage)\b/i.test(text);
  const noDamage=/成功[^。.!?\n]{0,15}(?:無傷|(?:不受|免受)(?:任何)?傷害)|\bno damage on a success|\bon a success(?:ful (?:save|saving throw|one))?\b[^.!?\n;]{0,45}\bno damage\b/i.test(text);
  const onSave=half && !noDamage ? "half" : noDamage && !half ? "none" : null;
  const dcText=text.match(/\bDC\s*(\d+)|豁免\s*(?:難度|DC)\s*(\d+)/i);
  const effect={ability,dc:dcText?Number(dcText[1]??dcText[2]):null,damage:simpleDamage?parts[0]:null,onSave:simpleDamage?onSave:"none"};
  if(ability && simpleDamage && !onSave) notes.push(t("zone.CheckSaveResult"));
  if(simpleDamage && scaling.length) {
    const increase=scaling.join(" ").match(/(?:增加|提升|increases? by)\s*(\d+)d(\d+)/i);
    if(increase && Number(increase[2])===parts[0].denomination) effect.damage.scaling={mode:"whole",number:Number(increase[1])};
    else notes.push(t("zone.CheckUpcasting"));
  }
  if((diceExpressions.length && !simpleDamage) || save.length>1) notes.push(t("zone.CheckComplexActivity"));
  if(/可(?:以)?看見|看得見|速度減半|不受影響|you can see|speed is halved|unaffected|每輪|每場戰鬥|once per round/i.test(text)) notes.push(t("zone.CheckSpecialConditions"));
  if(/附贈動作|bonus action/i.test(movingClause)) notes.push(t("zone.ManualBonusAction"));
  const incomplete=!!((diceExpressions.length && !simpleDamage) || save.length>1);
  if(!duration && /瞬間|瞬發|instantaneous/i.test(text)) notes.push(t("zone.CheckInstantDuration"));
  return {fields,notes,effect,duration,incomplete};
}

export function planActivities(item,parsed,newId) {
  const {effect,incomplete}=parsed;
  const activities=item.system.activities.contents;
  const proposed=[];
  const propose=(type,name,details={})=>{
    const row={_id:newId(),type,name,...details};
    proposed.push(row);
    return row._id;
  };
  const preferred=activities.filter(a=>a.activation?.type==="action" && a.consumption?.spellSlot);
  const starters=preferred.length?preferred:activities.filter(a=>a.activation?.type==="action");
  let start=starters.length===1?starters[0].id:activities.length===1?activities[0].id:"";
  if(!activities.length) {
    start=propose("utility",t("zone.ActivateArea"),{activation:{type:"action",override:item.type!=="spell" || !item.system.activation?.type},
      consumption:{spellSlot:item.type==="spell"}});
  }
  const repeatType=effect.ability?"save":effect.damage?"damage":null;
  const candidates=activities.filter(a=>(repeatType?a.type===repeatType:a.type!=="utility" || a.effects?.length) &&
    (!effect.ability || a.save?.ability?.has(effect.ability)) &&
    (!effect.damage || a.damage?.parts?.some(part=>part.types?.has(effect.damage.type))));
  let repeat=candidates.length===1?candidates[0].id:"";
  if(!repeat && candidates.length===0 && repeatType && !incomplete) {
    const damage=effect.damage;
    const parts=damage?[{number:damage.number,denomination:damage.denomination,types:[damage.type],
      scaling:damage.scaling??{mode:"",number:0}}]:[];
    const activity={activation:{type:"special",override:true},consumption:{spellSlot:false},
      damage:{parts,...(effect.ability?{onSave:effect.onSave}:{})}};
    if(effect.ability) activity.save={ability:[effect.ability],dc:effect.dc?{calculation:"",formula:String(effect.dc)}:{calculation:"spellcasting"}};
    repeat=propose(repeatType,t("zone.TriggerArea"),activity);
  }
  return {start,repeat,proposed};
}
