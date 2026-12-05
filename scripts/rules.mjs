import {t} from "./i18n.mjs";

export const ID = "reusable-spell-zones";
export const EVENTS = {
  get sweep() { return t("zone.EventSweep"); },
  get enter() { return t("zone.EventEnter"); },
  get end() { return t("zone.EventEnd"); },
  get appear() { return t("zone.EventAppear"); }
};
export const PRESETS = {
  guardians: { get name() { return t("zone.SpiritGuardians"); }, aliases: ["spiritguardians", "靈體守衛", "灵体卫士", "靈體衛士", "灵体守卫"], radius: 15, base: 3, dice: 3 },
  woodland: { get name() { return t("zone.ConjureWoodlandBeings"); }, aliases: ["conjurewoodlandbeings", "咒喚林地精群", "咒唤林地精群", "咒喚靈地精群", "咒唤灵地精群", "召喚林地生物", "召唤林地生物"], radius: 10, base: 4, dice: 5 },
  rain: { get name() { return t("zone.RainOfFire"); }, aliases:["rainoffire","火焰之雨"], radius:20, base:3, dice:3,
    save:"dex", damage:"fire", minutes:1}
};
export function presetKey(item) {
  if (item.type !== "spell" || item.system.source?.rules === "2014" || /legacy|2014/i.test(item.name)) return;
  const clean = s => String(s ?? "").normalize("NFKC").toLowerCase()
    .replace(/\b2024\b/g, "").replace(/[^a-z0-9\u3400-\u9fff]/g, "");
  for (const name of [item.system.identifier, item.name].map(clean)) {
    if (!name) continue;
    for (const [key,{aliases}] of Object.entries(PRESETS)) {
      if (aliases.includes(name)) return key;
      const parts=name.match(/[a-z]+|[\u3400-\u9fff]+/g);
      if (parts?.length===2 && parts.join("")===name && parts.every(part=>aliases.includes(part)) &&
          /^[a-z]/.test(parts[0])!==/^[a-z]/.test(parts[1])) return key;
    }
  }
}
export const creatureKey = token => token.actorLink ? token.actor?.uuid : token.uuid;
export const choosesExemptions = config => config.chooseExempt ?? ((config.preset ?? config.traits) === "guardians");
export const asksForSave = config => config.askForSave ?? ((config.preset ?? config.traits) === "woodland");
export const turnKey = (combat, state) => `${combat.id}/${state.round}/${state.combatantId}`;
export function configFor(item) {
  const custom = item.getFlag(ID, "config");
  if (custom?.mode === "off") return;
  if (custom?.mode === "custom") return custom;
  const key = presetKey(item);
  if (!key || !game.settings.get(ID, key)) return;
  const activities = item.system.activities.contents;
  const start = activities.find(a => a.consumption?.spellSlot && a.activation?.type === "action")
    ?? activities.find(a => a.activation?.type === "action") ?? activities[0];
  const template = key==="rain" ? {anchor:"template",height:40,placementRange:120,moveRange:60,
    moveMode:custom?.moveMode==="end"?"end":"path",moveAction:true,includeSource:true,attackAdvantage:true,hitDice:"1d6",hitType:"necrotic"} : {};
  return { preset: key, anchor: "follow", radius: PRESETS[key].radius, ...template,
    chooseExempt: custom?.chooseExempt ?? (key === "guardians"),
    askForSave: custom?.askForSave ?? (key === "woodland"),
    events: Object.keys(EVENTS).filter(event=>event!=="appear" || key==="rain" ||
      (key==="guardians" && game.settings.get(ID,"guardiansOnCast"))),
    limit: 1, start: start?.id, repeat: activities.find(a => a.save)?.id };
}
export function feetPerUnit(scene) {
  const units = String(scene.grid.units ?? "").trim().toLowerCase();
  return /^(m|meters?|metres?|公尺|米)$/.test(units) ? 1 / 0.3048 : 1;
}
export const sceneFeetPerPixel = scene => scene.grid.distance * feetPerUnit(scene) / scene.grid.size;

export const needsTemplate = zone => zone.anchor==="template" || (zone.anchor==="fixed" && zone.showTemplate===true);

// Distances between the nearest occupied square centers, with a circular radius and elevation.
// Token animation writes intermediate coordinates to the prepared document.
// Rules use committed positions unless a movement waypoint was supplied explicitly.
export function body(token, at = token._source ?? token) {
  const grid = token.parent.grid;
  const unit = grid.distance * feetPerUnit(token.parent), factor = sceneFeetPerPixel(token.parent);
  const w = at.width ?? token.width, h = at.height ?? token.height;
  return { x: at.x * factor + w * unit / 2, y: at.y * factor + h * unit / 2,
    z: (at.elevation ?? token.elevation ?? 0) * feetPerUnit(token.parent),
    rx: Math.max(0, w - 1) * unit / 2, ry: Math.max(0, h - 1) * unit / 2 };
}
export function sourceBody(zone, token, at = token._source ?? token) {
  const shape = body(token, at);
  if (!PRESETS[zone.preset??zone.traits] || zone.anchor !== "follow") return shape;
  // dnd5e expands an emanation's circular template by half the caster's larger dimension.
  const size = Math.max(at.width ?? token.width, at.height ?? token.height);
  const sourceRadius = size * token.parent.grid.distance * feetPerUnit(token.parent) / 2;
  return { ...shape, rx: 0, ry: 0, sourceRadius };
}
function residual(point, center, axis, extent) {
  const delta = point[axis] - center[axis];
  return delta - Math.max(-extent, Math.min(extent, delta));
}
export function distanceSquared(a, b, radius=0) {
  const dx = residual(a,b,"x",a.rx+b.rx), dy = residual(a,b,"y",a.ry+b.ry);
  const horizontal = Math.max(0, Math.hypot(dx,dy) - (a.sourceRadius ?? b.sourceRadius ?? 0));
  const cylinder = a.height>0 ? a : b.height>0 ? b : null;
  if (cylinder) {
    const z = cylinder===a ? b.z : a.z;
    return Math.max(horizontal, radius+cylinder.z-z, radius+z-cylinder.z-cylinder.height) ** 2;
  }
  return horizontal ** 2 + (a.z-b.z) ** 2;
}
export const within = (a,b,r) => distanceSquared(a,b,r) <= r*r + 1e-7;
// Current clients send explicit opt-outs. Respect older in-flight requests with an allowlist.
export function selectedMoveTargets(candidates,request) {
  if(request.resolveTargets===false) return [];
  const allowed=request.selection==null ? null : new Set(request.selection);
  const excluded=new Set(request.excluded??[]);
  return candidates.filter(target=>(!allowed || allowed.has(target.id)) && !excluded.has(target.id));
}

export function moveCovers(from,to,target,radius,mode="path") {
  return routeCovers([from,to],target,radius,mode);
}
export function routeCovers(points,target,radius,mode) {
  if(within(points.at(-1),target,radius)) return true;
  return mode==="path" && points.slice(1).some((p,i)=>entry(points[i],p,target,radius));
}
export const segmentLength = (a,b) => Math.hypot(b.x-a.x,b.y-a.y,(b.z??0)-(a.z??0));

export function routeLength(points) {
  return points.slice(1).reduce((sum,p,i)=>sum+segmentLength(points[i],p),0);
}
export function interpolate(a,b,t) {
  return { ...a, x:a.x+(b.x-a.x)*t, y:a.y+(b.y-a.y)*t, z:a.z+(b.z-a.z)*t };
}
// Squared distance to a rectangle is convex along a line. Find the closest point,
// then bisect the incoming edge to locate the first contact, including fast drags.
export function entry(from,to,other,radius,teleport=false) {
  if (within(from,other,radius)) return null;
  if (teleport) return within(to,other,radius) ? to : null;
  let lo=0, hi=1;
  for (let i=0;i<42;i++) {
    const a=(2*lo+hi)/3, b=(lo+2*hi)/3;
    if (distanceSquared(interpolate(from,to,a),other,radius) < distanceSquared(interpolate(from,to,b),other,radius)) hi=b;
    else lo=a;
  }
  hi = within(to,other,radius) ? 1 : (lo+hi)/2;
  if (!within(interpolate(from,to,hi),other,radius)) return null;
  lo=0;
  for (let i=0;i<28;i++) {
    const mid=(lo+hi)/2;
    if (within(interpolate(from,to,mid),other,radius)) hi=mid; else lo=mid;
  }
  return interpolate(from,to,hi);
}
export function durationSeconds(duration) {
  return Number(duration?.value || 0) * ({ turn:6, round:6, minute:60, hour:3600, day:86400, week:604800, month:2592000, year:31536000 }[duration?.units] ?? 0);
}
