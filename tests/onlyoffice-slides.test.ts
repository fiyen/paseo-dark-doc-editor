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
  const canvas = {
    clientWidth: 1000, clientHeight: 700, width: 2000, height: 1400,
    parentNode: {appendChild: (node: typeof nodes[number]) => nodes.push(node)},
    getBoundingClientRect: () => ({ left: 300, top: 120, width: 1000, height: 700 }),
  };
  const rect = {left:100, top:50, right:900, bottom:650};
  let page = 1;
  const api = {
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
    document: {
      getElementById: (id:string) => id === "id_viewer" ? canvas : plane,
      createElement: () => ({style:{},getContext:()=>({drawImage:vi.fn()}),toDataURL:()=>"data:image/jpeg;base64,/9j/"}),
      head:{appendChild:vi.fn()},
    },
    Asc: {editor:api,c_oAscTypeSelectElement:{Shape:6}},
    addEventListener: (type:string,listener:(e:unknown)=>void) => handlers.set(type,listener),
  };
  const install = new Function("document","emitHost","SESSION_TOKEN",onlyOfficeSlideScript +
    "\nsetupSlides(); return {mode:slideControl,pick:pickSlideObject};");
  const bridge = install({querySelector:()=>({contentWindow:win})}, (e:typeof events[number])=>events.push(e), "test");
  const mouse = (name:string, x:number, y:number, button=2) => handlers.get(name)!({
    target:plane, button, isTrusted:true, pointerType:"mouse", isPrimary:true, pointerId:5,
    clientX:x,clientY:y, preventDefault:vi.fn(),stopImmediatePropagation:vi.fn(),
  });
  return { bridge, events, mouse, box:nodes[0]!, next:()=>page++, rect };
}

describe("presentation selection bridge",()=>{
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
