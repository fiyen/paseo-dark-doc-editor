import { readFileSync } from "node:fs";
import { visualRequire } from "./selection-visuals";

let library: string | undefined;

export function htmlSelectionScript() {
  // Isolate the bundled UMD export from the user's window/AMD loader.
  if (library === undefined) {
    try {
      library = readFileSync(visualRequire().resolve("html2canvas/dist/html2canvas.min.js"), "utf8")
        .replace(/<\/script/gi, "<\\/script");
    } catch { library = ""; }
  }
  return `
var captureRuntime;
function getCaptureRuntime() {
  if (!captureRuntime) {
    var module = {exports:{}}, exports = module.exports, define;
    ${library}
    captureRuntime = module.exports;
  }
  return captureRuntime;
}
function snapshotArea(left,top,right,bottom) {
  var width = Math.max(1, window.innerWidth), height = Math.max(1, window.innerHeight);
  var l = Math.max(0,Math.floor(left)), t = Math.max(0,Math.floor(top));
  var r = Math.min(width,Math.ceil(right)), b = Math.min(height,Math.ceil(bottom));
  var id = Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
  var ref = {id:id,width:width,height:height};
  function finish(data) { send({type:"selection-preview",id:id,data:data || ""}); }
  if (r <= l || b <= t) {finish("");return ref;}
  var margin = Math.max(10,Math.min(64,Math.round(Math.max(r-l,b-t)*0.085)));
  var x=Math.max(0,l-margin),y=Math.max(0,t-margin);
  var w=Math.min(width,r+margin)-x,h=Math.min(height,b+margin)-y;
  var scale=Math.min(2,1280/Math.max(w,h));
  function encode(canvas) {
    var ctx=canvas.getContext("2d");
    ctx.strokeStyle="#e24927";
    ctx.lineWidth=2;
    ctx.strokeRect((l-x)*scale-1,(t-y)*scale-1,(r-l)*scale+2,(b-t)*scale+2);
    var data=canvas.toDataURL("image/jpeg",0.91).split(",")[1];
    if(data.length>580000)data=canvas.toDataURL("image/jpeg",0.70).split(",")[1];
    finish(data.length<=580000?data:"");
  }
  try {
    getCaptureRuntime()(document.documentElement,{
      x:x+window.scrollX,y:y+window.scrollY,width:w,height:h,scale:scale,
      logging:false,backgroundColor:"#fff",imageTimeout:650,allowTaint:false,
      ignoreElements:function(el){
        return el.id==="__dde-live-markers__" || el.hasAttribute("data-dde-ui") ||
          el===quickBoxEl || el===hoverBoxEl || el===tempSelEl ||
          el.tagName==="IFRAME" || el.tagName==="SCRIPT" || el.tagName==="OBJECT";
      },
      onclone:function(doc){
        doc.querySelectorAll("input,textarea,select,[contenteditable=true]").forEach(function(el){
          el.style.visibility="hidden";
        });
      }
    }).then(encode).catch(function(){finish("");});
  } catch(e) {finish("");}
  return ref;
}
`;
}
