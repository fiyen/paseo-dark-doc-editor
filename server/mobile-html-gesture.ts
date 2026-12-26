import { BOX_LONG_PRESS_MS } from "../shared/mobile-selection";

// WebView keeps a continuous drag. A stationary release after the hold arms the
// native overlay instead, so the next drag starts outside WebView on Android.
export const mobileHtmlGestureScript = String.raw`
(function(){
  var finger=null, holdTimer=0, quiet=false;
  function clearHold(){
    if(holdTimer)clearTimeout(holdTimer);
    holdTimer=0;
  }
  function finish(rect,armNext){
    clearHold();
    var g=finger;
    finger=null;
    if(!g || !g.active)return;
    clearQuickBox();
    var result={type:"touch-draw-end",rect:rect || null,armNext:!!armNext};
    if(armNext){
      result.startX=Math.min(1,Math.max(0,g.x/g.vw));
      result.startY=Math.min(1,Math.max(0,g.y/g.vh));
    }
    send(result);
  }
  function cancel(){finish(null);}
  function hasSelection(){
    var sel=window.getSelection();
    return sel && !sel.isCollapsed;
  }
  window.addEventListener("message",function(e){
    var d=e.data;
    if(!d || d.source!=="dark-doc-editor-paseo" || d.type!=="set-drawing")return;
    quiet=!!d.active;
    setSelectionOutlinesOnly(quiet);
    if(!quiet && finger && finger.active)cancel();
  });
  window.addEventListener("touchstart",function(e){
    if(finger)cancel();
    var el=e.target;
    if(quiet || e.touches.length!==1 || !el || !el.closest || hasSelection() || el.isContentEditable ||
       el.closest('button,a,input,label,select,textarea,video,audio,summary,[role="button"],[role="slider"],[draggable="true"],[data-dde-ui],#__dde-live-markers__'))return;
    var t=e.touches[0];
    var g=finger={id:t.identifier,x:t.clientX,y:t.clientY,vw:Math.max(1,innerWidth),vh:Math.max(1,innerHeight)};
    holdTimer=setTimeout(function(){
      holdTimer=0;
      if(finger!==g || hasSelection() || quiet)return cancel();
      g.active=true;
      stopMom();
      showFixedBox("quick",g.x-5,g.y-5,10,10,"border:2px solid white;border-radius:50%;background:#38bdf8;");
      send({type:"touch-draw-start"});
    },${BOX_LONG_PRESS_MS});
  },{capture:true,passive:true});
  window.addEventListener("touchmove",function(e){
    var g=finger;
    if(!g)return;
    var t=e.touches[0];
    if(e.touches.length!==1 || t.identifier!==g.id || hasSelection())return cancel();
    var x=Math.max(0,Math.min(g.vw,t.clientX)),y=Math.max(0,Math.min(g.vh,t.clientY));
    var w=Math.abs(x-g.x),h=Math.abs(y-g.y);
    if(!g.active){
      if(Math.hypot(w,h)>10)cancel();
      return;
    }
    if(!e.cancelable)return cancel();
    e.preventDefault();
    e.stopPropagation();
    var l=Math.min(x,g.x),top=Math.min(y,g.y);
    var valid=w>=18 || h>=14;
    if(valid)g.dragged=true;
    g.rect=valid ?
      {x:l/g.vw,y:top/g.vh,w:w/g.vw,h:h/g.vh} : null;
    showFixedBox("quick",l,top,w,h,"border:2px solid #38bdf8;box-shadow:0 0 0 200vmax rgba(15,23,42,.30);");
  },{capture:true,passive:false});
  window.addEventListener("touchend",function(e){
    var g=finger;
    if(!g || !g.active || e.touches.length || hasSelection())return cancel();
    if(e.cancelable)e.preventDefault();
    e.stopPropagation();
    finish(g.rect,!g.dragged);
  },{capture:true,passive:false});
  window.addEventListener("contextmenu",function(e){
    if(finger && finger.active && finger.rect)e.preventDefault();
  },true);
  window.addEventListener("touchcancel",cancel,true);
  window.addEventListener("blur",cancel);
  window.addEventListener("pagehide",cancel);
  window.addEventListener("resize",function(){
    if(finger && (innerWidth!==finger.vw || innerHeight!==finger.vh))cancel();
  });
  document.addEventListener("selectionchange",function(){if(finger && hasSelection())cancel();});
})();
`;
