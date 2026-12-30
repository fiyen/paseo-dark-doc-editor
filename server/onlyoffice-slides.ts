// Runs in our ONLYOFFICE wrapper. The proxied presentation editor shares this
// origin. Never measure relative to the outer frame (toolbar, notes, thumbnails).
export const onlyOfficeSlideScript = String.raw`
  var slideBoxMode = false, slideControl = null, setSlideSelection = null, pickSlideObject = null;
  var playSlides = null, captureSlideArea = null;
  function slideEvent(type, fields) {
    emitHost(Object.assign({source:"dark-doc-editor-oo", sessionToken:SESSION_TOKEN, type:type}, fields));
  }
  function setupSlides() {
    var frame = document.querySelector("iframe");
    var win = frame && frame.contentWindow;
    if (!win || slideControl) return;
    var doc = win.document, api = win.Asc && win.Asc.editor || win.editor;
    var canvas = doc.getElementById("id_viewer"), plane = doc.getElementById("id_viewer_overlay");
    if (!api || !canvas || !plane || !canvas.parentNode) return;

    // Production SDK builds shorten WordControl, DrawingDocument and SlideCurrentRect.
    // Resolve their two back-references once; validate the live rectangle every time.
    function objects(o) {
      return Object.values(Object.getOwnPropertyDescriptors(o)).map(function(p){return p.value;})
        .filter(function(v){return v && typeof v === "object" && !Array.isArray(v) && v !== win && v !== doc && !v.nodeType;});
    }
    function slideRect(r) {
      if (!r || ![r.left,r.top,r.right,r.bottom].every(Number.isFinite)) return false;
      var w = r.right-r.left, h = r.bottom-r.top;
      var ratio = api.get_PresentationWidth()/api.get_PresentationHeight();
      return w>8 && h>8 && Math.abs(w-h*ratio) < Math.max(3, w*.005);
    }
    var drawing, rectKey;
    function bounds() {
      if (api.asc_IsSlidePageMode && !api.asc_IsSlidePageMode()) return null;
      if (drawing && slideRect(drawing[rectKey])) return drawing[rectKey];
      var controls = api.WordControl ? [api.WordControl] : objects(api);
      for (var control of controls) {
        var nested = objects(control);
        if (control !== api.WordControl && !nested.includes(api)) continue;
        for (var d of nested) {
          if (d === api || (d !== control.m_oDrawingDocument && !objects(d).includes(control))) continue;
          var keys = Object.keys(d).filter(function(k){return slideRect(d[k]);});
          if (keys.length === 1) {
            drawing = d; rectKey = keys[0]; return drawing[rectKey];
          }
        }
      }
      return null;
    }
    // During a demonstration getCurrentPage() still reports the editor's page.
    // The player has its own canvas, including any pillarbox/letterbox margins.
    var playingPage = 0;
    function playerCanvas() {
      return doc.querySelector && doc.querySelector("#presentation-preview canvas");
    }
    function geometry() {
      if (playingPage) {
        var player=playerCanvas(), aspect=api.get_PresentationWidth()/api.get_PresentationHeight();
        if (!player || !player.clientWidth || !player.clientHeight || !(aspect>0) || !Number.isFinite(aspect)) return null;
        var w=Math.min(player.clientWidth,player.clientHeight*aspect), h=w/aspect;
        return {page:playingPage,playing:true,x:(player.clientWidth-w)/2,y:(player.clientHeight-h)/2,w:w,h:h};
      }
      var page = api.getCurrentPage()+1;
      if (!Number.isInteger(page) || page < 1 || page > api.getCountPages()) return null;
      var r = bounds();
      if (!r || !canvas.clientWidth || !canvas.clientHeight) return null;
      return {page:page,x:r.left,y:r.top,w:r.right-r.left,h:r.bottom-r.top};
    }
    function point(e, g) {
      var surface=g.playing ? playerCanvas() : canvas, c=surface.getBoundingClientRect();
      return {x:((e.clientX-c.left)*surface.clientWidth/c.width-g.x)/g.w,
              y:((e.clientY-c.top)*surface.clientHeight/c.height-g.y)/g.h};
    }
    function clamp(v) { return Math.min(1,Math.max(0,v)); }
    function clip(x,y,w,h) {
      return {x:clamp(x),y:clamp(y),w:clamp(x+w)-clamp(x),h:clamp(y+h)-clamp(y)};
    }
    var drag = null, timer = 0, suppressUntil = 0;
    var box = doc.createElement("div");
    box.style.cssText = "display:none;position:absolute;z-index:15;pointer-events:none;box-sizing:border-box;border:2px solid #1677ff;border-radius:3px;background:#257dff24;box-shadow:0 0 0 1px white,inset 0 0 0 1px #fffb";
    box.className = "dde-slide-marquee";
    canvas.parentNode.appendChild(box);
    var cursorStyle = doc.createElement("style");
    cursorStyle.textContent = "#id_viewer_overlay.dde-box-mode,#presentation-preview.dde-box-mode canvas{cursor:crosshair!important}";
    doc.head.appendChild(cursorStyle);
    function cancel() {
      if (drag && drag.g.playing) suppressUntil=Date.now()+400;
      if (drag && drag.surface.hasPointerCapture(drag.id)) drag.surface.releasePointerCapture(drag.id);
      drag = null; box.style.display = "none";
    }
    function setMode(enabled) {
      cancel(); slideBoxMode = enabled;
      plane.classList.toggle("dde-box-mode", enabled);
      var player=playerCanvas();
      if (player) player.parentNode.classList.toggle("dde-box-mode",enabled);
    }
    slideControl = setMode;
    setMode(slideBoxMode);

    // Keep the selection attached to its slide while zooming, panning or changing pages.
    // Draw on a separate, pointer-transparent layer, never into the source canvas.
    var marks = [], selectionTimer = 0, previous = "";
    function attach(node,g) {
      var parent=g.playing ? playerCanvas().parentNode : canvas.parentNode;
      if (node.parentNode!==parent) parent.appendChild(node);
    }
    function layoutMarks() {
      var g = geometry();
      var key = JSON.stringify(g);
      if (key === previous) return;
      previous = key;
      for (var item of marks) {
        var r = item.area, el = item.node;
        el.style.display = g && g.page === r.page ? "block" : "none";
        if (!g || g.page !== r.page) continue;
        attach(el,g);
        el.style.left=(g.x+r.x*g.w)+"px"; el.style.top=(g.y+r.y*g.h)+"px";
        el.style.width=(r.w*g.w)+"px"; el.style.height=(r.h*g.h)+"px";
      }
    }
    setSlideSelection = function(areas, jump) {
      clearInterval(selectionTimer);
      for (var mark of marks) mark.node.remove();
      marks = []; previous = "";
      if (!Array.isArray(areas)) return;
      for (var area of areas.slice(0,24)) {
        if (!area || !Number.isInteger(area.page) || ![area.x,area.y,area.w,area.h].every(Number.isFinite)) continue;
        var outline = box.cloneNode(false);
        outline.className="dde-slide-selection";
        outline.style.background="transparent";
        outline.style.zIndex="14";
        canvas.parentNode.appendChild(outline);
        marks.push({area:area,node:outline});
      }
      if (marks.length) {
        var page=marks[0].area.page;
        if (jump && page>0 && page<=api.getCountPages()) {
          if (!playingPage) api.goToPage(page-1);
          else if (playingPage!==page) api.DemonstrationGoToSlide(page-1);
        }
        layoutMarks();
        selectionTimer = setInterval(layoutMarks,120);
      }
    };
    function changed(g) {
      var now = geometry();
      return !now || now.playing!==g.playing || now.page!==g.page || now.x!==g.x || now.y!==g.y || now.w!==g.w || now.h!==g.h;
    }
    function capture(g, r) {
      var surface=g.playing ? playerCanvas() : canvas;
      var sx=surface.width/surface.clientWidth, sy=surface.height/surface.clientHeight;
      var x=(g.x+r.x*g.w)*sx, y=(g.y+r.y*g.h)*sy, w=r.w*g.w*sx, h=r.h*g.h*sy;
      if (x < -1 || y < -1 || x+w > surface.width+1 || y+h > surface.height+1 || w<1 || h<1) return;
      var c=doc.createElement("canvas"), scale=Math.min(1,1200/Math.max(w,h));
      c.width=Math.max(1,Math.round(w*scale)); c.height=Math.max(1,Math.round(h*scale));
      c.getContext("2d").drawImage(surface,x,y,w,h,0,0,c.width,c.height);
      var data=c.toDataURL("image/jpeg",.86).split(",")[1];
      if (data && data.length>600000) {
        c.width=Math.max(1,Math.round(c.width*.65)); c.height=Math.max(1,Math.round(c.height*.65));
        c.getContext("2d").drawImage(surface,x,y,w,h,0,0,c.width,c.height);
        data=c.toDataURL("image/jpeg",.72).split(",")[1];
      }
      if (!data || data.length>600000) return;
      return {id:"ppt-"+Date.now()+"-"+Math.random().toString(36).slice(2,10),data:data,
              width:Math.round(g.w*sx),height:Math.round(g.h*sy)};
    }
    function choose(g,r,manual,append,text) {
      if (!r || !(r.w>0 && r.h>0) || changed(g)) return;
      var image;
      try { image=capture(g,r); } catch (_) {}
      slideEvent("slide-selection",{page:g.page, left:r.x, top:r.y,width:r.w,height:r.h,
        manual:manual,append:append,selectedText:text||"",capture:image});
    }
    // The Presentation API reports object geometry in mm, and page size in EMUs.
    function syncNative(explicit) {
      if (playingPage || drag || slideBoxMode) return;
      var g=geometry();
      if (!g || api.asc_getSelectedDrawingObjectsCount()!==1) return;
      var text=api.asc_GetSelectedText(false) || "";
      var types=win.Asc.c_oAscTypeSelectElement;
      for(var entry of api.getSelectedElements()) {
        var kind=entry.get_ObjectType();
        if (![types.Image,types.Shape,types.Chart,types.Table].includes(kind)) continue;
        var value=entry.get_ObjectValue();
        var pos=value && value.get_Position && value.get_Position();
        if (!pos || !pos.get_X || !pos.get_Y || !value.get_Width || !value.get_Height) continue;
        var x=pos.get_X(),y=pos.get_Y(),w=value.get_Width(),h=value.get_Height();
        if (![x,y,w,h].every(Number.isFinite)) continue;
        var fx=36000/api.get_PresentationWidth(), fy=36000/api.get_PresentationHeight();
        choose(g,clip(x*fx,y*fy,w*fx,h*fy),!!explicit,false,text.trim().slice(0,3900));
        return true;
      }
    }
    pickSlideObject = function() {
      try { if (syncNative(true)) return; } catch (_) {}
      slideEvent("slide-unavailable");
    };
    function delayedSync() {
      clearTimeout(timer);
      timer=setTimeout(function(){try {syncNative();} catch (_) {}},70);
    }
    function stop(e) { e.preventDefault(); e.stopImmediatePropagation(); }
    function area(e) {
      var p=point(e,drag.g), a=drag.start;
      return clip(Math.min(p.x,a.x),Math.min(p.y,a.y),Math.abs(p.x-a.x),Math.abs(p.y-a.y));
    }
    captureSlideArea=function(data) {
      var g=geometry(), r=data.area;
      if (!g || g.page!==data.page || !r || ![r.x,r.y,r.w,r.h].every(Number.isFinite)) return;
      choose(g,clip(r.x,r.y,r.w,r.h),true,!!data.append,"");
    };
    if (typeof api.asc_registerCallback==="function" && typeof api.DemonstrationGoToSlide==="function" &&
        typeof api.EndDemonstration==="function") {
      api.asc_registerCallback("asc_onDemonstrationSlideChanged",function(index) {
        if (!Number.isInteger(index) || index<0 || index>=api.getCountPages()) return;
        cancel();
        playingPage=index+1;
        slideEvent("slide-playing",{page:playingPage,total:api.getCountPages()});
      });
      api.asc_registerCallback("asc_onEndDemonstration",function() {
        if (!playingPage) return;
        playingPage=0;
        setMode(false);
        slideEvent("slide-ended");
      });
      playSlides=function(data) {
        if (data.type==="slide-focus") {
          if (playingPage) win.focus();
          return;
        }
        if (data.type==="slide-stop") {
          if (playingPage) api.EndDemonstration();
          else slideEvent("slide-ended");
          return;
        }
        if (playingPage) { slideEvent("slide-playing",{page:playingPage,total:api.getCountPages()}); return; }
        var page=data.page===undefined ? api.getCurrentPage() : data.page-1;
        var start=doc.querySelector("#slot-btn-reading-view button");
        if (!start || start.disabled || !Number.isInteger(page) || page<0 || page>=api.getCountPages()) {
          slideEvent("slide-play-failed");
          return;
        }
        setMode(false);
        // Use the embedded player. Requesting fullscreen inside the child frame
        // would hide the host's selection controls and needs a trusted gesture.
        start.click();
        if (page!==0) api.DemonstrationGoToSlide(page);
        win.focus();
      };
    }
    win.addEventListener("pointerdown",function(e) {
      clearTimeout(timer);
      var surface=playingPage ? playerCanvas() : plane;
      if (!e.isTrusted || !surface || e.target!==surface || e.pointerType==="touch" || !e.isPrimary) return;
      suppressUntil=0; // A fresh click after boxing must still advance immediately.
      if (!(e.button===2 && !e.shiftKey) && !(e.button===0 && (slideBoxMode || e.altKey))) return;
      var g=geometry();
      if (!g) { if(slideBoxMode) slideEvent("slide-unavailable"); return; }
      var start=point(e,g);
      if (start.x<0 || start.y<0 || start.x>1 || start.y>1) {
        if (playingPage && e.button===0) { stop(e); suppressUntil=Date.now()+400; }
        return;
      }
      stop(e);
      attach(box,g);
      drag={start:start,g:g,down:e,id:e.pointerId,moved:false,surface:surface};
      surface.setPointerCapture(e.pointerId);
    },true);
    win.addEventListener("pointermove",function(e) {
      if (!drag || drag.id!==e.pointerId) return;
      stop(e);
      if (changed(drag.g)) { cancel(); slideEvent("slide-unavailable"); return; }
      if (!drag.moved && Math.hypot(e.clientX-drag.down.clientX,e.clientY-drag.down.clientY)<6) return;
      drag.moved=true;
      var g=drag.g,r=area(e);
      box.style.display="block";
      box.style.left=(g.x+r.x*g.w)+"px"; box.style.top=(g.y+r.y*g.h)+"px";
      box.style.width=(r.w*g.w)+"px"; box.style.height=(r.h*g.h)+"px";
    },true);
    win.addEventListener("pointerup",function(e) {
      if (!drag || drag.id!==e.pointerId) {
        if (e.button===0 && e.target===plane && e.isTrusted) delayedSync();
        return;
      }
      if (changed(drag.g)) { stop(e); cancel(); slideEvent("slide-unavailable"); return; }
      var state=drag,r=area(e);
      cancel();
      if (!state.g.playing && !state.moved && state.down.button===2) {
        // Let the ordinary context click reach ONLYOFFICE only once a drag is ruled out.
        plane.dispatchEvent(new win.PointerEvent("pointerdown",state.down));
        return;
      }
      stop(e);
      if (!state.moved || !r.w || !r.h) {
        if (!state.moved && state.down.altKey) {
          setMode(false);
          slideEvent("slide-point",{page:state.g.page,left:state.start.x,top:state.start.y,append:e.ctrlKey||e.metaKey});
        }
        return;
      }
      suppressUntil=Date.now()+400;
      setMode(false);
      choose(state.g,r,true,e.ctrlKey||e.metaKey,"");
    },true);
    win.addEventListener("contextmenu",function(e) {
      if ((e.target===plane || (playingPage && e.target===playerCanvas())) && (drag || Date.now()<suppressUntil)) stop(e);
    },true);
    ["mousedown","mouseup","click","auxclick"].forEach(function(type) {
      win.addEventListener(type,function(e) {
        if (!playingPage || e.target!==playerCanvas()) return;
        if (drag || Date.now()<suppressUntil) stop(e);
      },true);
    });
    win.addEventListener("keydown",function(e) {
      if (e.key!=="Escape" || (!drag && !slideBoxMode)) return;
      stop(e); setMode(false); slideEvent("slide-cancel");
    },true);
    win.addEventListener("keyup",function(e) {
      if (e.shiftKey && e.key.startsWith("Arrow")) delayedSync();
    },true);
    win.addEventListener("pointercancel",cancel,true);
    win.addEventListener("blur",cancel);
    slideEvent("slide-ready");
  }
`;
