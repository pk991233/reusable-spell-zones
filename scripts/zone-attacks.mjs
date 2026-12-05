import {ID,body,creatureKey,within} from "./rules.mjs";
import {t} from "./i18n.mjs";

export function installZoneAttacks(sceneZones,center) {
  if(!game.modules.get("midi-qol")?.active) return ()=>false;
  const attacks=new WeakMap();
  function modifiers(activity) {
    const kind=activity?.attack?.type?.classification;
    if(!kind || !activity.actor || !canvas.scene) return [];
    return sceneZones(canvas.scene).filter(({source,zone})=>["template","fixed"].includes(zone.anchor) && source.actor?.uuid===activity.actor.uuid &&
      (zone.attackAdvantage || zone.hitDice) && (zone.attackKind==="all" || (zone.attackKind??"spell")===kind));
  }
  Hooks.on("midi-qol.preAttackRollConfig",workflow=>{
    const rows=modifiers(workflow.activity);
    if(!rows.length) {attacks.delete(workflow);return;}
    const byTarget=new Map();
    for(const target of workflow.targets) {
      if(!target.document) continue;
      const hits=rows.filter(row=>!row.zone.exempt?.includes(creatureKey(target.document)) &&
        within(center(row),body(target.document),row.zone.radius));
      byTarget.set(target.document.uuid,hits);
    }
    if(!byTarget.size) return;
    if([...byTarget.values()].every(hits=>hits.some(row=>row.zone.attackAdvantage)))
      workflow.attackRollModifierTracker.advantage.add(ID,t("zone.AttackAdvantageSource"));
    attacks.set(workflow,{byTarget,included:new Set()});
  });
  const hitTargets=workflow=>new Set([...(workflow.hitTargets??[]),...(workflow.hitTargetsEC??[])]);
  function rollBonus(zone,workflow) {
    return new CONFIG.Dice.DamageRoll(zone.hitDice,{},{
      type:zone.hitType,isCritical:!!workflow.isCritical,properties:["mgc"],flavor:zone.name,[ID]:true
    }).evaluate();
  }
  // Add the die to the original damage workflow so Midi handles mitigation and undo together.
  Hooks.on("midi-qol.DamageRollComplete",async workflow=>{
    const attack=attacks.get(workflow), hits=hitTargets(workflow);
    if(!attack || !hits.size || workflow.aborted || workflow.isFumble) return;
    const targets=attack.byTarget;
    const first=targets.get(hits.values().next().value.document.uuid)??[];
    const shared=first.filter(row=>row.zone.hitDice && [...workflow.targets].every(t=>
      targets.get(t.document.uuid)?.includes(row)));
    const rolls=(workflow.bonusDamageRolls??[]).filter(r=>!r.options[ID]);
    for(const row of shared) rolls.push(await rollBonus(row.zone,workflow));
    if(shared.length || rolls.length!==(workflow.bonusDamageRolls?.length??0))
      await workflow.setBonusDamageRolls(rolls);
    attack.included=new Set(shared);
  });
  // Hit-only activities, or a shared roll with different riders per target.
  Hooks.on("midi-qol.RollComplete",async workflow=>{
    const attack=attacks.get(workflow);
    attacks.delete(workflow);
    if(!attack || workflow.aborted || workflow.isFumble) return;
    for(const target of hitTargets(workflow)) {
      for(const row of attack.byTarget.get(target.document.uuid)??[]) {
        if(!row.zone.hitDice || attack.included.has(row)) continue;
        const roll=await rollBonus(row.zone,workflow);
        new MidiQOL.DamageOnlyWorkflow(workflow.actor,workflow.token,roll.total,row.zone.hitType,[target],roll,
          {flavor:row.zone.name,itemCardUuid:"new",isCritical:!!workflow.isCritical});
      }
    }
  });
  // Midi's own per-target attack mode keeps advantage on eligible targets only.
  return (activity,usage)=>activity.attackRollPerTarget!==undefined && activity.attackRollPerTarget!=="always" &&
    !activity.target?.template?.type && (usage.midiOptions?.targetsToUse??game.user.targets)?.size!==1 &&
    modifiers(activity).length>0;
}
