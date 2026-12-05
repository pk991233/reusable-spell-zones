import {ID, sceneFeetPerPixel, sourceBody} from "./rules.mjs";
import {t} from "./i18n.mjs";

const slowId="rszGuardianSlow1";
export async function syncGuardianSlow(actor,wanted) {
  const markers=actor.effects.filter(effect=>effect.getFlag(ID,"slow"));
  const keep=wanted && (markers.find(effect=>effect.id===slowId) ?? markers[0]);
  const extra=markers.filter(effect=>effect!==keep).map(effect=>effect.id);
  if(extra.length) {
    try { await actor.deleteEmbeddedDocuments("ActiveEffect",extra); }
    catch(error) { if(extra.some(id=>actor.effects.get(id)?.getFlag(ID,"slow"))) throw error; }
  }
  if(!wanted) return;
  if(keep) {
    if(keep.disabled) await keep.update({disabled:false});
    return;
  }
  // An actor-scoped ID makes simultaneous GM writes converge on the same document.
  // Existing legacy markers keep their IDs. Never replace an unrelated effect.
  const data={name:t("zone.Slow"),img:"icons/svg/wing.svg",transfer:false,flags:{[ID]:{slow:true}},
    changes:["walk","fly","swim","climb","burrow"].map(key=>({
      key:`system.attributes.movement.${key}`,mode:CONST.ACTIVE_EFFECT_MODES.MULTIPLY,value:"0.5",priority:50}))};
  if(!actor.effects.has(slowId)) data._id=slowId;
  try { await actor.createEmbeddedDocuments("ActiveEffect",[data],{keepId:true}); }
  catch(error) { if(!actor.effects.some(effect=>effect.getFlag(ID,"slow"))) throw error; }
}

// Keep the graphic on the Token so Foundry animates and hides both together.
// The ActiveEffect alone owns the rules; drawing a circle never triggers a save.
export function guardianAuras(sceneZones) {
  const circles = new Map();

  function remove(id) {
    const graphic = circles.get(id)?.graphic;
    if (graphic && !graphic.destroyed) graphic.destroy();
    circles.delete(id);
  }

  function refresh() {
    if (!globalThis.canvas?.ready || !canvas.scene) return;
    const active = new Set();
    const scale = sceneFeetPerPixel(canvas.scene);
    for (const {source, effect, zone} of sceneZones(canvas.scene)) {
      if (zone.anchor !== "follow" || (zone.preset ?? zone.traits) !== "guardians") continue;
      const token = source.object;
      if (!token || token.destroyed || (!game.user.isGM && source.hidden)) continue;
      const id = effect.uuid;
      active.add(id);
      const shape = sourceBody(zone, source);
      const radius = (zone.radius + shape.sourceRadius) / scale;
      const color = zone.type === "necrotic" ? 0xa67bdc : 0xe9bb58;
      let circle = circles.get(id);
      if (circle?.graphic.parent !== token || circle.graphic.destroyed) {
        remove(id);
        const graphic = token.addChildAt(new PIXI.Graphics(), 0);
        graphic.eventMode = "none";
        circle = {graphic};
        circles.set(id, circle);
      }
      circle.graphic.position.set(source.width * canvas.scene.grid.size / 2, source.height * canvas.scene.grid.size / 2);
      if (circle.radius === radius && circle.color === color) continue;
      circle.graphic.clear().lineStyle(2, color, 0.9).beginFill(color, 0.09).drawCircle(0, 0, radius).endFill();
      circle.radius = radius;
      circle.color = color;
    }
    for (const id of circles.keys()) if (!active.has(id)) remove(id);
  }

  function clear() {
    for (const id of circles.keys()) remove(id);
  }
  return {refresh, clear};
}
