import {segmentLength} from "./rules.mjs";

// Move the existing drawing on each client. The scene document already contains
// the destination; rendering a frame never writes coordinates or triggers a save.
const motions = new WeakMap();

function makePath(points) {
  const legs = [];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1], end = points[i];
    const dx = end.x - start.x, dy = end.y - start.y;
    const distance = segmentLength(start, end);
    if (!distance) continue;
    legs.push({start, dx, dy, distance, offset:length});
    length += distance;
  }
  return {legs, length};
}

export function pendingTemplateAnimation(template) {
  const motion = motions.get(template);
  return motion?.finish ? motion.done : undefined;
}

export function stopTemplateAnimation(object) {
  const motion = motions.get(object.document);
  if (motion?.object === object) motion.finish?.();
}

export function animateTemplateMove(template, revision, points) {
  const previous = motions.get(template);
  if (previous?.revision === revision) return previous.done;
  previous?.finish?.();

  const board = globalThis.canvas;
  if (!board?.ready || board.scene?.id !== template.parent.id || !Array.isArray(points) || points.length < 2) return;
  const {legs, length} = makePath(points);
  if (!length) return;
  const destination = points.at(-1);
  const size = template.parent.grid.size;
  // Four grid spaces per second, with a short minimum for tiny adjustments.
  const duration = Math.min(3500, Math.max(160, 250 * length / Math.max(1, size)));
  const object = template.object, ticker = board.app?.ticker;
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const tokenAnimationOff = game.settings?.settings?.has("core.animateToken") && !game.settings.get("core", "animateToken");
  const draw = object?.isVisible && !object.destroyed && ticker && !reduced && !tokenAnimationOff;

  let resolve, timer, highlight, shapePivot, gridPivot;
  let legIndex = 0;
  const done = new Promise(completed => { resolve = completed; });
  const motion = {object, revision, done, finish};
  motions.set(template, motion);
  const startTime = performance.now();

  function finish() {
    if (!motion.finish) return;
    motion.finish = null;
    motion.object = null;
    clearTimeout(timer);
    if (draw) {
      ticker.remove(frame);
      if (shapePivot && !object.destroyed) object.pivot.copyFrom(shapePivot);
      if (gridPivot && !highlight.destroyed) highlight.pivot.copyFrom(gridPivot);
    }
    resolve();
  }
  function frame() {
    if (object.destroyed || !board.ready || board.scene?.id !== template.parent.id) return finish();
    const elapsed = performance.now() - startTime;
    if (elapsed >= duration) return finish();
    const traveled = length * elapsed / duration;
    while (legIndex + 1 < legs.length && traveled >= legs[legIndex + 1].offset) legIndex++;
    const leg = legs[legIndex], fraction = (traveled - leg.offset) / leg.distance;
    const dx = destination.x - (leg.start.x + leg.dx * fraction);
    const dy = destination.y - (leg.start.y + leg.dy * fraction);
    object.pivot.set(shapePivot.x + dx, shapePivot.y + dy);
    if (gridPivot && !highlight.destroyed) highlight.pivot.set(gridPivot.x + dx, gridPivot.y + dy);
  }

  // A background tab may pause its canvas ticker. Finish on time in that case too.
  timer = setTimeout(finish, duration);
  if (draw) {
    try {
      object.position.set(destination.x, destination.y);
      object.highlightGrid();
      shapePivot = object.pivot.clone();
      highlight = board.interface.grid.getHighlightLayer(object.highlightId);
      gridPivot = highlight?.pivot.clone();
      frame();
      if (motion.finish) ticker.add(frame);
    } catch (error) {
      console.warn("reusable-spell-zones | Could not animate the template", error);
      finish();
    }
  }
  return done;
}
