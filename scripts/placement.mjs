import {body, feetPerUnit, within} from "./rules.mjs";
import {circleAppearance} from "./templates.mjs";
import {t} from "./i18n.mjs";

let pendingPlacement;
let cleanup = Promise.resolve();

export function snapTemplatePoint(point) {
  const snapped=canvas.templates.getSnappedPoint(point);
  return {x:Math.round(snapped.x),y:Math.round(snapped.y)};
}

export function createPreview(scene, elevation, config, point) {
  // An unsaved document gives ordinary players the same preview without creating a scene template.
  const document = new CONFIG.MeasuredTemplate.documentClass({
    ...circleAppearance(scene, config), ...point, elevation, author: game.user.id
  }, {parent: scene});
  const highlightId = `reusable-spell-zones.preview.${foundry.utils.randomID()}`;
  class PlacementPreview extends canvas.templates.constructor.placeableClass {
    get highlightId() { return highlightId; }
  }
  return canvas.templates.preview.addChild(new PlacementPreview(document));
}

export function movePreview(preview, point) {
  if (!preview || preview.destroyed || (point.x === preview.document.x && point.y === preview.document.y)) return;
  preview.document.updateSource({x: point.x, y: point.y});
  preview.renderFlags.set({refreshPosition: true});
}

export function choosePoint(scene, elevation, source, config = {}, movement) {
  pendingPlacement?.abort();
  const request = new AbortController();
  pendingPlacement = request;
  // Restore the previous sheet and remove its listeners before starting another placement.
  const result = cleanup.then(() => request.signal.aborted ? null : pickPoint(scene, elevation, source, config, request.signal, movement));
  cleanup = result.catch(() => {});
  return result.finally(() => { if (pendingPlacement === request) pendingPlacement = undefined; });
}

async function pickPoint(scene, elevation, source, config, signal, movement) {
  if (!canvas.ready || canvas.scene?.id !== scene.id || movement?.preview.destroyed) return null;
  const showRadius = config.radius > 0;
  const board = canvas.app.canvas ?? canvas.app.view;
  const listeners = new AbortController();
  const capture = {capture: true, signal: listeners.signal};
  const unit = feetPerUnit(scene);
  const feetPerPixel = scene.grid.distance * unit / scene.grid.size;
  let preview = movement?.preview, lastPointer, pressed, shiftKey = false;
  let resolvePick;
  const selected = new Promise(resolve => { resolvePick = resolve; });
  const cancel = () => resolvePick(null);

  function screenPosition(event) {
    const rect = board.getBoundingClientRect(), screen = canvas.app.screen;
    return {x: (event.clientX - rect.left) * screen.width / rect.width,
      y: (event.clientY - rect.top) * screen.height / rect.height};
  }
  function position(event) {
    const point = event ? canvas.stage.toLocal(screenPosition(event)) : canvas.mousePosition;
    if (movement) return movement.project(point,shiftKey);
    if (!showRadius) return point;
    if (!shiftKey) return snapTemplatePoint(point);
    return {x: Math.round(point.x), y: Math.round(point.y)};
  }

  function showPoint(point) {
    movePreview(preview,point);
    movement?.measure?.(point);
  }
  function refresh() {
    if (preview && (!movement || lastPointer)) showPoint(position(lastPointer));
  }
  function move(event) {
    if (movement && (event.target !== board || (pressed && event.pointerId !== pressed.id))) return;
    lastPointer = event;
    shiftKey = event.shiftKey;
    refresh();
  }
  function key(event) {
    if (event.key === "Escape" && event.type === "keydown") {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    } else if (event.key === "Shift") {
      shiftKey = event.shiftKey;
      refresh();
    }
  }
  function pick(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    shiftKey = event.shiftKey;
    const point = position(event);
    const center = {x: point.x * feetPerPixel, y: point.y * feetPerPixel, z: elevation * unit, rx: 0, ry: 0};
    if (config.placementRange && !within(body(source), center, config.placementRange)) {
      move(event);
      ui.notifications.warn(t("move.PlacementRange",{distance:config.placementRange}));
      return;
    }
    resolvePick(center);
  }
  function press(event) {
    if (event.target !== board || event.button !== 0 || pressed || event.isPrimary === false) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const icon = movement.template.object?.controlIcon;
    const screen = screenPosition(event);
    const onHandle = !movement.continuing && icon?.visible && icon.getBounds().contains(screen.x, screen.y);
    pressed = {id: event.pointerId, x: event.clientX, y: event.clientY, onHandle};
    move(event);
  }
  function release(event) {
    if (!pressed || event.pointerId !== pressed.id || event.button !== 0) return;
    const start = pressed;
    pressed = null;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.target !== board) return cancel();
    // Clicking the handle can start aiming. A drag from it uses the release coordinates.
    if (start.onHandle && Math.hypot(event.clientX-start.x, event.clientY-start.y) < 4) {
      lastPointer = undefined;
      showPoint(movement.from);
      return;
    }
    shiftKey = event.shiftKey;
    const endpoint = position(event);
    showPoint(endpoint);
    if (endpoint.x !== movement.from.x || endpoint.y !== movement.from.y) resolvePick({endpoint,free:!!shiftKey});
  }
  const teardown = Hooks.on("canvasTearDown", cancel);
  const pan = showRadius ? Hooks.on("canvasPan", refresh) : null;
  const destroyed = showRadius ? Hooks.on("destroyMeasuredTemplate", object => {
    if (object === preview) cancel();
  }) : null;
  const sheet = showRadius ? source?.actor?.sheet : null;
  const isMinimized = () => sheet?.minimized ?? sheet?._minimized;
  const minimize = sheet?.rendered && !isMinimized();
  try {
    signal.addEventListener("abort", cancel, {once: true});
    if (movement) {
      // Intercept the entire gesture before PIXI can also drag the underlying template.
      window.addEventListener("pointerdown", press, capture);
      window.addEventListener("pointermove", move, capture);
      window.addEventListener("pointerup", release, capture);
      window.addEventListener("pointercancel", event => { if (pressed?.id === event.pointerId) cancel(); }, capture);
      window.addEventListener("blur", cancel, {signal: listeners.signal});
    } else board.addEventListener("pointerdown", pick, capture);
    window.addEventListener("keydown", key, capture);
    if (showRadius) window.addEventListener("keyup", key, capture);
    if (showRadius && !movement) {
      preview = createPreview(scene, elevation, config, position());
      board.addEventListener("pointermove", move, capture);
      await Promise.all([preview.draw(), minimize && sheet.minimize()]);
    }
    ui.notifications.info(config.pickMessage ?? t("move.PlaceHint"));
    return await selected;
  } finally {
    listeners.abort();
    Hooks.off("canvasTearDown", teardown);
    if (pan !== null) Hooks.off("canvasPan", pan);
    if (destroyed !== null) Hooks.off("destroyMeasuredTemplate", destroyed);
    signal.removeEventListener("abort", cancel);
    if (!movement && preview && !preview.destroyed) preview.destroy({children: true});
    if (minimize && sheet.rendered && isMinimized()) await sheet.maximize();
  }
}
