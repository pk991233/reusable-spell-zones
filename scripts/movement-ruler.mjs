import {routeLength} from "./rules.mjs";
import {t} from "./i18n.mjs";

// This preview belongs to the mover. Its distances use the same scale as the spell budget.
export function createMovementRuler(scale) {
  const line=canvas.controls.addChild(new PIXI.Graphics());
  line.eventMode="none";
  const badge=line.addChild(new PIXI.Graphics());
  const label=badge.addChild(new PIXI.Text("",{fontFamily:"sans-serif",fontSize:14,fontWeight:"bold",fill:0xffffff}));
  label.position.set(7,3);
  const color=game.user.color.css;
  let points=[];
  function redraw() {
    if(line.destroyed || !points.length) return;
    const zoom=canvas.stage.scale.x;
    line.clear();
    for(const [width,tint] of [[4,0x262421],[2,color]]) {
      line.lineStyle(width/zoom,tint);
      line.moveTo(points[0].x,points[0].y);
      for(const p of points.slice(1)) line.lineTo(p.x,p.y);
    }
    line.lineStyle(1/zoom,0x262421).beginFill(color);
    for(const p of points) line.drawCircle(p.x,p.y,3/zoom);
    line.endFill();
    label.text=t("move.DistanceFeet",{distance:Number((routeLength(points)*scale).toFixed(2))});
    badge.clear().beginFill(0x292723,0.94).drawRoundedRect(0,0,label.width+14,label.height+6,4).endFill();
    const end=points.at(-1);
    badge.scale.set(1/zoom);
    badge.position.set(end.x+7/zoom,end.y-(label.height+13)/zoom);
  }
  const pan=Hooks.on("canvasPan",redraw);
  return {
    show(path) {points=path;redraw();},
    destroy() {Hooks.off("canvasPan",pan);if(!line.destroyed) line.destroy({children:true});}
  };
}
