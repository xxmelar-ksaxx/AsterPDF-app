import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PageViewport } from 'pdfjs-dist';
import { textRange, type TextRect, type SelectionLine } from '../pdf/text-range';
import type { Paragraph } from '../pdf/paragraphs';
import type { TextMarkupSelection } from '../pdf/comments';

// Added text is drawn as SVG. Use the same shaped glyphs as the visible
// overlay, including justified runs and variable-width spaces.
export function overlayLines(stage: HTMLElement, ids: string[] | null, scale: number) {
  const lines: SelectionLine[] = [];
  const origin=stage.getBoundingClientRect();
  const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
  for (const element of stage.querySelectorAll<SVGGElement>('.overlay-layer [data-overlay-kind="text"]')) {
    if (ids && !ids.includes(element.dataset.overlayId!)) continue;
    const rows=new Map<string,SelectionLine>();
    let offset=0;
    const runs=Array.from(element.querySelectorAll('tspan')).sort((a,b)=>Number(a.dataset.textOffset)-Number(b.dataset.textOffset));
    for (const span of runs) {
      const node=span.firstChild;
      if (!(node instanceof Text)) continue;
      const y=span.getAttribute('y')!;
      const row:SelectionLine=rows.get(y) ?? {top:Infinity,bottom:-Infinity,glyphs:[]};
      const rtl=getComputedStyle(span).direction==='rtl';
      const range=document.createRange();
      for (const {index,segment} of segmenter.segment(node.data)) {
        range.setStart(node,index);
        range.setEnd(node,index+segment.length);
        const rect=range.getBoundingClientRect();
        if (!rect.width) continue;
        row.top=Math.min(row.top,(rect.top-origin.top)/scale);
        row.bottom=Math.max(row.bottom,(rect.bottom-origin.top)/scale);
        const space=index===0 && row.glyphs.length && Number(span.dataset.textOffset)>offset;
        row.glyphs.push({text:(space?' ':'')+segment,rtl,left:(rect.left-origin.left)/scale,right:(rect.right-origin.left)/scale});
      }
      offset=Number(span.dataset.textOffset)+node.length;
      if (row.glyphs.length) rows.set(y,row);
    }
    lines.push(...rows.values());
  }
  return lines;
}

let selected: TextMarkupSelection | undefined;
export const selectedTextRange = () => selected;

export function useTextRange(page: number, viewport: PageViewport | null, enabled: boolean, clearObjects: () => void) {
  const [rects,setRects] = useState<TextRect[]>([]);
  const owner = useRef<TextMarkupSelection | undefined>(undefined);
  const suppress = useRef(false);
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    suppress.current=false;
    if (!enabled) return;
    const clear = () => {
      stop.current?.();
      if (owner.current && selected === owner.current) selected = undefined;
      owner.current = undefined;
      setRects(previous => previous.length ? [] : previous);
    };
    const down = (e: globalThis.PointerEvent) => {
      suppress.current = false;
      if (e.button === 0 && !(e.target as Element).closest('[data-added-text-controls], [role=menu]')) clear();
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') clear(); };
    const copy = (e: ClipboardEvent) => {
      if (!selected || selected !== owner.current || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', selected.text);
    };
    window.addEventListener('pointerdown',down,true);
    window.addEventListener('keydown',key);
    window.addEventListener('copy',copy,true);
    return () => {
      clear();
      window.removeEventListener('pointerdown',down,true);
      window.removeEventListener('keydown',key);
      window.removeEventListener('copy',copy,true);
    };
  },[page,viewport,enabled]);

  const begin = (e:PointerEvent<HTMLDivElement>, block:Pick<Paragraph,'rows'|'rtl'|'overlayIds'>) => {
    if (!enabled || !viewport || (!block.rows && !block.overlayIds?.length) || e.button !== 0 || e.ctrlKey || e.metaKey) return;
    const stage=e.currentTarget, scale=viewport.scale;
    const point = (x:number,y:number) => {
      const box=stage.getBoundingClientRect();
      return {x:(x-box.left)/scale,y:(y-box.top)/scale};
    };
    const start=point(e.clientX,e.clientY);
    let range: ReturnType<typeof textRange>;
    const move = (event:globalThis.PointerEvent) => {
      if (event.pointerId!==e.pointerId) return;
      const end=point(event.clientX,event.clientY);
      if (!range && Math.hypot(end.x-start.x,end.y-start.y)*scale<3) return;
      if (!range) {
        range=textRange(block,start,block.overlayIds ? overlayLines(stage,block.overlayIds,scale) : []);
        if (!range) return;
        clearObjects();
        window.getSelection()?.removeAllRanges();
        suppress.current=true;
      }
      const {text,rects}=range(end);
      setRects(rects);
      const quadPoints=rects.flatMap(({left,right,top,bottom}) =>
        [top,bottom].flatMap(y => [left,right].flatMap(x => viewport.convertToPdfPoint(x*scale,y*scale))));
      selected = owner.current = text ? {page,text,quadPoints} : undefined;
    };
    const finish = (event:globalThis.PointerEvent) => {
      if (event.pointerId!==e.pointerId) return;
      if (event.type==='pointerup') move(event);
      stop.current?.();
    };
    stop.current=()=>{
      window.removeEventListener('pointermove',move);
      window.removeEventListener('pointerup',finish);
      window.removeEventListener('pointercancel',finish);
      stop.current=undefined;
    };
    window.addEventListener('pointermove',move);
    window.addEventListener('pointerup',finish);
    window.addEventListener('pointercancel',finish);
  };
  return {begin,suppress,visual:viewport && rects.map(({left,right,top,bottom},i)=>
    <span className="edit-text-range" key={i} style={{left:left*viewport.scale,top:top*viewport.scale,
      width:(right-left)*viewport.scale,height:(bottom-top)*viewport.scale}}/>)};
}
