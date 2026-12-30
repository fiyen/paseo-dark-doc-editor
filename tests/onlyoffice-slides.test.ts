import { describe, expect, it, vi } from "vitest";
import { onlyOfficeSlideScript } from "../server/onlyoffice-slides";
import { SelectionImages } from "../client/visual-delivery";
import { visualBundleSchema } from "../shared/types";

// Test the generated wrapper in its own scope, with no access to the host document.
function editor() {
  const events: Record<string, unknown>[] = [];
  const handlers = new Map<string, (e: unknown) => void>();
  const nodes: Array<{ style: Record<string,string> }> = [];
  const plane = {
    classList: { toggle: vi.fn() }, setPointerCapture: vi.fn(), hasPointerCapture: () => false,
  };
  const callbacks = new Map<string, (page?: number) => void>();
  const preview = {
    ...plane, width: 2400, height: 1600, clientWidth: 1200, clientHeight: 800,
    parentNode: {appendChild: vi.fn(), classList: { toggle: vi.fn() }},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 1200, height: 800}),
  };
  const drawImage = vi.fn();
  const start = { disabled:false, click:vi.fn(() => callbacks.get("asc_onDemonstrationSlideChanged")!(0)) };
  const canvas = {
    clientWidth: 1000, clientHeight: 700, width: 2000, height: 1400,
    parentNode: {appendChild: (node: typeof nodes[number]) => nodes.push(node)},
    getBoundingClientRect: () => ({ left: 300, top: 120, width: 1000, height: 700 }),
  };
  const rect = {left:100, top:50, right:900, bottom:650};
  let page = 1;
  const api = {
    asc_registerCallback: (name:string,cb:(page?:number)=>void) => callbacks.set(name,cb),
    DemonstrationGoToSlide: (n:number) => callbacks.get("asc_onDemonstrationSlideChanged")!(n),
    EndDemonstration: () => callbacks.get("asc_onEndDemonstration")!(),
    WordControl: {m_oDrawingDocument:{SlideCurrentRect:rect}},
    getCurrentPage: () => page, getCountPages: () => 4,
    get_PresentationWidth: () => 9144000, get_PresentationHeight: () => 6858000,
    asc_getSelectedDrawingObjectsCount: () => 1, asc_GetSelectedText: () => "Selection",
    getSelectedElements: () => [{
      get_ObjectType: () => 6, get_ObjectValue: () => ({
        get_Position: () => ({get_X: () => 25.4, get_Y: () => 38.1}),
        get_Width: () => 76.2, get_Height: () => 38.1,
      }),
    }],
  };
  const win = {
    focus: vi.fn(),
    document: {
      querySelector: (s:string) => s === "#presentation-preview canvas" ? preview :
        s === "#slot-btn-reading-view button" ? start : null,
      getElementById: (id:string) => id === "id_viewer" ? canvas : plane,
      createElement: () => ({style:{},getContext:()=>({drawImage}),toDataURL:()=>"data:image/jpeg;base64,/9j/"}),
      head:{appendChild:vi.fn()},
    },
    Asc: {editor:api,c_oAscTypeSelectElement:{Shape:6}},
    addEventListener: (type:string,listener:(e:unknown)=>void) => handlers.set(type,listener),
  };
  const install = new Function("document","emitHost","SESSION_TOKEN",onlyOfficeSlideScript +
    "\nsetupSlides(); return {mode:slideControl,pick:pickSlideObject,play:playSlides};");
  const bridge = install({querySelector:()=>({contentWindow:win})}, (e:typeof events[number])=>events.push(e), "test");
  const mouse = (name:string, x:number, y:number, button=2, target=plane, altKey=false) => {
    const preventDefault = vi.fn();
    handlers.get(name)!({
      target, button, altKey, isTrusted:true, pointerType:"mouse", isPrimary:true, pointerId:5,
      clientX:x,clientY:y, preventDefault,stopImmediatePropagation:vi.fn(),
    });
    return preventDefault.mock.calls.length > 0;
  };
  return { bridge, events, mouse, box:nodes[0]!, next:()=>page++, rect, preview, start, api, drawImage };
}

describe("presentation selection bridge",()=>{
  it("uses the player page and actual frame, excluding margins at double pixel density",()=>{
    const {bridge,mouse,preview,events,api,drawImage,box}=editor();
    bridge.play({type:"slide-play"});
    expect(events.at(-1)).toMatchObject({type:"slide-playing",page:2});
    api.DemonstrationGoToSlide(3);
    expect(api.getCurrentPage()).toBe(1);
    // 4:3 inside 1200 x 800 with a 66.67px margin on each side.
    expect(mouse("pointerdown",30,200,2,preview)).toBe(false);
    expect(mouse("pointerdown",200,200,2,preview)).toBe(true);
    mouse("pointermove",600,400,2,preview);
    expect(box.style).toMatchObject({display:"block",left:"200px",top:"200px"});
    mouse("pointerup",600,400,2,preview);
    expect(events.at(-1)).toMatchObject({type:"slide-selection",page:4,height:.25,
      capture:{width:2133,height:1600}});
    expect(events.at(-1)?.top).toBeCloseTo(.25, 8);
    expect(events.at(-1)?.left).toBeCloseTo(.125, 8);
    expect(drawImage.mock.calls[0]![0]).toBe(preview);
    expect(mouse("click",600,400,0,preview)).toBe(true);
    expect(mouse("pointerdown",300,200,0,preview)).toBe(false);
    expect(mouse("click",300,200,0,preview)).toBe(false);
    bridge.play({type:"slide-stop"});
    expect(events.at(-1)?.type).toBe("slide-ended");
  });

  it("honors the Review start page, supports Alt and cancels a drag on a timed page turn",()=>{
    const {bridge,mouse,preview,events,api,box}=editor();
    bridge.play({type:"slide-play",page:3});
    expect(events.at(-1)).toMatchObject({type:"slide-playing",page:3});
    expect(mouse("pointerdown",300,120,0,preview,true)).toBe(true);
    mouse("pointermove",420,220,0,preview,true);
    api.DemonstrationGoToSlide(3);
    mouse("pointerup",420,220,0,preview,true);
    expect(box.style.display).toBe("none");
    expect(events.some(e=>e.type==="slide-selection")).toBe(false);
  });

  it("keeps the editor available if its player cannot start",()=>{
    const {bridge,events,start,api}=editor();
    start.disabled=true;
    bridge.play({type:"slide-play"});
    expect(start.click).not.toHaveBeenCalled();
    expect(events.at(-1)?.type).toBe("slide-play-failed");
    expect(api.getCurrentPage()).toBe(1);
  });

  it("paints before release, measures the slide rather than the application and keeps the original page",()=>{
    const {events,mouse,box}=editor();
    mouse("pointerdown",480,290);
    mouse("pointermove",800,530);
    expect(box.style).toMatchObject({display:"block",left:"180px",top:"170px",width:"320px"});
    expect(events).toHaveLength(1);
    mouse("pointerup",800,530);
    expect(events[1]).toMatchObject({type:"slide-selection",page:2,left:.1,top:.2,width:.4,manual:true,
      capture:{width:1600,height:1200}});
    expect(box.style.display).toBe("none");
  });
  it("cancels a gesture on a slide change and ignores unarmed left drags",()=>{
    const {events,mouse,bridge,next}=editor();
    mouse("pointerdown",480,290,0);
    mouse("pointermove",800,530,0);
    bridge.mode(true);
    mouse("pointerdown",480,290,0);
    next();
    mouse("pointermove",810,540,0);
    mouse("pointerup",810,540,0);
    expect(events.map(e=>e.type)).toEqual(["slide-ready","slide-unavailable"]);
  });
  it("converts native mm coordinates and preserves a text selection",()=>{
    const {bridge,events}=editor();
    bridge.pick();
    expect(events[1]).toMatchObject({page:2,type:"slide-selection",selectedText:"Selection"});
    expect(events[1]?.left).toBeCloseTo(.1);
    expect(events[1]?.width).toBeCloseTo(.3);
    expect(events[1]?.top).toBeCloseTo(.2);
  });
  it("sends the captured image with the slide number instead of an HTML label",async()=>{
    const cache = new SelectionImages();
    cache.receive({id:"clip",data:"/9j/"});
    const visuals = visualBundleSchema.parse({version:"1:2",images:[],incomplete:false,
      items:[{page:3,index:1,left:20,top:30,right:90,bottom:110,width:300,height:200,live:"clip",slide:true}]});
    const result = await cache.outgoing("check",visuals,"zh-CN");
    expect(result.prompt).toContain("第 3 页");
    expect(result.prompt).not.toContain("HTML");
    expect(result.media?.images?.[0]?.data).toBe("/9j/");
    expect(result.incomplete).toBe(false);
  });
});
