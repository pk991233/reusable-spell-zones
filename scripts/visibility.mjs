import { body, feetPerUnit, sceneFeetPerPixel } from "./rules.mjs";

// Use the caster's senses at the crossing, even when a single drag ends behind a wall.
export function sees(source,target,contact,mover) {
  if(target.hidden || !source.object || !target.object) return false;
  const scene=source.parent, unit=feetPerUnit(scene);
  const scale=1/sceneFeetPerPixel(scene);
  const start=mover===source && contact ? contact : body(source);
  const end=mover===target && contact ? contact : body(target);
  const origin={x:start.x*scale,y:start.y*scale};
  const dest={x:end.x*scale,y:end.y*scale};
  const senses=source.detectionModes.filter(m=>m.enabled);
  const special=senses.filter(m=>m.id==="blindsight" || /seeinvis|truesight|seeinvisibility/i.test(m.id));
  const blinded=source.hasStatusEffect(CONFIG.specialStatusEffects.BLIND);
  const invisible=target.hasStatusEffect(CONFIG.specialStatusEffects.INVISIBLE);
  if((blinded || invisible) && !special.length) return false;
  const inSpecialRange=special.some(m=>(!blinded || m.id==="blindsight") &&
    Math.hypot(end.x-start.x,end.y-start.y,end.z-start.z)<=m.range*unit);
  const offset=Math.min(target.object.w,target.object.h)/4;
  const tests=[[0,0],[offset,offset],[offset,-offset],[-offset,offset],[-offset,-offset]].map(([x,y])=>({
    point:new PIXI.Point(dest.x+x,dest.y+y),los:new Map()
  }));
  const backend=CONFIG.Canvas.polygonBackends.sight;
  const clear=tests.some(({point})=>(origin.x===point.x && origin.y===point.y) || !backend.testCollision(origin,point,{type:"sight",mode:"any"}));
  if(!clear) return false;
  if(!scene.tokenVision) return (!blinded && !invisible) || inSpecialRange;
  const vision=new CONFIG.Canvas.visionSourceClass({sourceId:"spell-zone-"+foundry.utils.randomID(),object:source.object});
  try {
    vision.initialize({...source.object._getVisionSourceData(),...origin,elevation:start.z/unit});
    const modes=CONFIG.Canvas.detectionModes;
    return senses.some(mode=>{
      const impl=modes[mode.id];
      return impl && (impl.type===foundry.canvas.perception.DetectionMode.DETECTION_TYPES.SIGHT || mode.id==="blindsight") &&
        impl.testVisibility(vision,mode,{object:target.object,tests});
    });
  } finally {vision.destroy();}
}
