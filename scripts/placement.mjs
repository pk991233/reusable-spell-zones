import {body, feetPerUnit, within} from "./rules.mjs";
import {circleAppearance} from "./templates.mjs";

let pendingPlacement;
let cleanup = Promise.resolve();

function createPreview(scene, elevation, config, point) {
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

export function choosePoint(scene, elevation, source, config = {}) {
  pendingPlacement?.abort();
  const request = new AbortController();
  pendingPlacement = request;
  // Restore the previous sheet and remove its listeners before starting another placement.
  const result = cleanup.then(() => request.signal.aborted ? null : pickPoint(scene, elevation, source, config, request.signal));
  cleanup = result.catch(() => {});
  return result.finally(() => { if (pendingPlacement === request) pendingPlacement = undefined; });
}

async function pickPoint(scene, elevation, source, config, signal) {
  if (!canvas.ready || canvas.scene?.id !== scene.id) return null;
  const showRadius = config.radius > 0;
  const board = canvas.app.canvas ?? canvas.app.view;
  const capture = {capture: true};
  const unit = feetPerUnit(scene);
  const feetPerPixel = scene.grid.distance * unit / scene.grid.size;
  let preview, lastPointer, shiftKey = false;
  let resolvePick;
  const selected = new Promise(resolve => { resolvePick = resolve; });
  const cancel = () => resolvePick(null);

  function position(event) {
    let point = canvas.mousePosition;
    if (event) {
      const rect = board.getBoundingClientRect();
      const screen = canvas.app.screen;
      point = canvas.stage.toLocal({
        x: (event.clientX - rect.left) * screen.width / rect.width,
        y: (event.clientY - rect.top) * screen.height / rect.height
      });
    }
    if (!showRadius) return point;
    if (!shiftKey) point = canvas.templates.getSnappedPoint(point);
    return {x: Math.round(point.x), y: Math.round(point.y)};
  }

  function refresh() {
    if (!preview || preview.destroyed) return;
    const point = position(lastPointer);
    if (point.x === preview.document.x && point.y === preview.document.y) return;
    preview.document.updateSource(point);
    preview.renderFlags.set({refreshPosition: true});
  }
  function move(event) {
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
      ui.notifications.warn(`請選擇距施放者 ${config.placementRange} 呎內的位置。`);
      return;
    }
    resolvePick(center);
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
    board.addEventListener("pointerdown", pick, capture);
    window.addEventListener("keydown", key, capture);
    if (showRadius) {
      preview = createPreview(scene, elevation, config, position());
      board.addEventListener("pointermove", move, capture);
      window.addEventListener("keyup", key, capture);
      await Promise.all([preview.draw(), minimize && sheet.minimize()]);
    }
    ui.notifications.info(config.pickMessage ?? "移動滑鼠預覽範圍，左鍵放置。按住 Shift 自由定位，Esc 取消。");
    return await selected;
  } finally {
    board.removeEventListener("pointerdown", pick, capture);
    board.removeEventListener("pointermove", move, capture);
    window.removeEventListener("keydown", key, capture);
    window.removeEventListener("keyup", key, capture);
    Hooks.off("canvasTearDown", teardown);
    if (pan !== null) Hooks.off("canvasPan", pan);
    if (destroyed !== null) Hooks.off("destroyMeasuredTemplate", destroyed);
    signal.removeEventListener("abort", cancel);
    if (preview && !preview.destroyed) preview.destroy({children: true});
    if (minimize && sheet.rendered && isMinimized()) await sheet.maximize();
  }
}
