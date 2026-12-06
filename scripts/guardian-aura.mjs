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

// Foundry moves a local clone while aiming, then animates the real token through
// its waypoints. Parent each drawing to the object whose motion it represents.
export function followAuras(sceneZones) {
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
    const previews=new Map();
    for(const preview of canvas.tokens?.preview?.children ?? []) {
      if(preview._original && !preview.destroyed) previews.set(preview._original,preview);
    }
    for (const {source, effect, zone} of sceneZones(canvas.scene)) {
      if (zone.anchor !== "follow") continue;
      const token = source.object;
      if (!token || token.destroyed || (!game.user.isGM && source.hidden)) continue;
      const id = effect.uuid;
      active.add(id);
      const shape = sourceBody(zone, source);
      const radius = (zone.radius + (shape.sourceRadius ?? 0)) / scale;
      const rx=shape.rx/scale, ry=shape.ry/scale;
      const trait=zone.preset ?? zone.traits;
      const color = trait==="guardians" ? (zone.type==="necrotic" ? 0xa67bdc : 0xe9bb58)
        : trait==="woodland" ? 0x60b97b : 0x648abc;
      draw(id,token,radius,rx,ry,color);
      const preview=previews.get(token);
      if(preview) {
        const previewId=id+".preview";
        active.add(previewId);
        draw(previewId,preview,radius,rx,ry,color);
      }
    }
    for (const id of circles.keys()) if (!active.has(id)) remove(id);
  }

  function draw(id,token,radius,rx,ry,color) {
    let circle=circles.get(id);
    if(circle?.graphic.parent!==token || circle.graphic.destroyed) {
      remove(id);
      const graphic=token.addChildAt(new PIXI.Graphics(),0);
      graphic.eventMode="none";
      circle={graphic};
      circles.set(id,circle);
    }
    const center=token.document.getCenterPoint({x:0,y:0});
    circle.graphic.position.set(center.x,center.y);
    if(circle.radius===radius && circle.color===color && circle.rx===rx && circle.ry===ry) return;
    const graphic=circle.graphic.clear().lineStyle(2,color,0.9).beginFill(color,token.isPreview ? 0 : 0.09);
    if(rx || ry) graphic.drawRoundedRect(-rx-radius,-ry-radius,2*(rx+radius),2*(ry+radius),radius);
    else graphic.drawCircle(0,0,radius);
    graphic.endFill();
    Object.assign(circle,{radius,color,rx,ry});
  }

  function forget(token) {
    for(const [id,{graphic}] of circles) {
      if(graphic.parent===token || graphic.parent?._original===token) remove(id);
    }
  }

  function clear() {
    for (const id of circles.keys()) remove(id);
  }
  return {refresh, forget, clear};
}
