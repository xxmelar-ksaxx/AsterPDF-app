import type { OriginalPdfText } from '../types';
import { reviewPage } from './review-text';
import type { TextRect } from '../pdf/text-range';
import { selectedTextRange } from './useTextRange';
import { t } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { TextLayer, type PDFDocumentProxy, type PageViewport } from 'pdfjs-dist';
import type { TextMarkupSelection } from '../pdf/comments';

type Layer = {retain:(viewport:PageViewport|null)=>void;originals:OriginalPdfText[];page:number; viewport:PageViewport; preview:(rects:TextRect[])=>void};
const layers = new Map<HTMLElement,Layer>();
// Cache only recent visible Arabic pages. The weak key lets a closed PDF go.
const reviewGlyphs = new WeakMap<Uint8Array,Map<number,Promise<OriginalPdfText[]>>>();
function arabicGlyphs(bytes:Uint8Array,page:number) {
  let cache=reviewGlyphs.get(bytes);
  if (!cache) { cache=new Map(); reviewGlyphs.set(bytes,cache); }
  let result=cache.get(page);
  if (!result) {
    if(cache.size>=8) cache.delete(cache.keys().next().value!);
    result=window.aster.listOriginalText(bytes,page).then(objects=>
      objects.filter(o=>o.spans?.length && /\p{Script=Arabic}/u.test(o.text))).catch(()=>[]);
    cache.set(page,result);
  }
  return result;
}
let reviewSelection: TextMarkupSelection[] = [];
const painted = new Set<Layer>();

function clearReview() {
  reviewSelection=[];
  for (const layer of painted) { layer.preview([]); layer.retain(null); }
  painted.clear();
}

function reviewDrag(source:HTMLElement, x:number, y:number) {
  const origin=source.parentElement!.getBoundingClientRect();
  const start={x:x-origin.left,y:y-origin.top};
  const anchor=layers.get(source)!;
  const fixed=new Map<Layer,TextMarkupSelection>();
  let reverse=false;
  const cache=new Map<HTMLElement,ReturnType<typeof reviewPage>>();
  return (clientX:number,clientY:number,word=false)=>{
    const selections:TextMarkupSelection[]=[];
    const previous=new Set(painted);
    const anchorY=source.parentElement!.getBoundingClientRect().top+start.y;
    const backwards=clientY<anchorY;
    if (backwards!==reverse) fixed.delete(anchor);
    reverse=backwards;
    for(const [container,layer] of layers) {
      const {viewport}=layer;
      const box=container.parentElement!.getBoundingClientRect();
      if (box.bottom<Math.min(anchorY,clientY) || box.top>Math.max(anchorY,clientY)) continue;
      const end=clientY>=box.top && clientY<=box.bottom ? {x:clientX-box.left,y:clientY-box.top} : null;
      const saved=fixed.get(layer);
      if (!end && saved && painted.has(layer)) {
        selections.push(saved);
        previous.delete(layer);
        continue;
      }
      fixed.delete(layer);
      let select=cache.get(container);
      if (!select) { select=reviewPage(container,viewport,layer.originals); cache.set(container,select); }
      const result=container===source
        ? backwards && !end ? select(null,start) : select(start,end,word)
        : backwards ? select(end,null) : select(null,end);
      if (!result?.text) continue;
      const rects=result.rects.map(r=>({left:Math.max(0,r.left),right:Math.min(viewport.width,r.right),
        top:Math.max(0,r.top),bottom:Math.min(viewport.height,r.bottom)})).filter(r=>r.right>r.left && r.bottom>r.top);
      if (!rects.length) continue;
      layer.preview(rects);
      if (!painted.has(layer)) layer.retain(viewport);
      painted.add(layer);
      previous.delete(layer);
      const quadPoints=rects.flatMap(({left,right,top,bottom})=>
        [top,bottom].flatMap(cy=>[left,right].flatMap(cx=>viewport.convertToPdfPoint(cx,cy))));
      const selection={page:layer.page,text:result.text,quadPoints};
      if (!end) fixed.set(layer,selection);
      selections.push(selection);
    }
    for (const layer of previous) {
      layer.preview([]);
      fixed.delete(layer);
      if (layer!==anchor) { painted.delete(layer); layer.retain(null); }
    }
    return selections.sort((a,b)=>a.page-b.page);
  };
}

// Pointer capture keeps events on the starting page. Re-evaluate the
// endpoint after wheel scrolling and when another text layer becomes ready.
function beginReview(source:HTMLElement,x:number,y:number) {
  const anchor=layers.get(source)!;
  const select=reviewDrag(source,x,y);
  const viewer=source.closest<HTMLElement>('.viewer-scroll');
  const initialScroll=viewer?.scrollTop ?? 0;
  let frame=0, moved=false;
  let clientX=x,clientY=y;
  anchor.retain(anchor.viewport);
  painted.add(anchor);
  const refresh=()=>{
    if (!moved && viewer && Math.abs(viewer.scrollTop-initialScroll)>=2) moved=true;
    if (moved && source.isConnected) select(clientX,clientY);
  };
  const tick=()=>{
    frame=0;
    if (!viewer || !moved) return;
    const box=viewer.getBoundingClientRect();
    const distance=clientY-Math.max(box.top+32,Math.min(box.bottom-32,clientY));
    if (!distance) return;
    const before=viewer.scrollTop;
    viewer.scrollTop+=Math.sign(distance)*Math.min(32,Math.ceil(Math.abs(distance)*.65));
    if (before!==viewer.scrollTop) frame=requestAnimationFrame(tick);
  };
  viewer?.addEventListener('scroll',refresh);
  viewer?.addEventListener('reviewready',refresh);
  const stop=()=>{
    cancelAnimationFrame(frame);
    viewer?.removeEventListener('scroll',refresh);
    viewer?.removeEventListener('reviewready',refresh);
  };
  return {
    move(px:number,py:number) {
      clientX=px;
      clientY=py;
      moved ||= Math.hypot(px-x,py-y)>=2;
      refresh();
      if (moved && !frame) frame=requestAnimationFrame(tick);
      return moved;
    },
    finish(px:number,py:number) {
      stop();
      const result=moved ? select(px,py) : [];
      if (!result.some(s=>s.page===anchor.page)) { painted.delete(anchor); anchor.retain(null); }
      return {moved,result};
    },
    cancel(){ stop(); clearReview(); }
  };
}

function onReviewPointer(event:PointerEvent) {
  if(event.button===0 && !(event.target as Element).closest('.markup-tool')) clearReview();
}
function onReviewCopy(event:ClipboardEvent) {
  if(!reviewSelection.length || !event.clipboardData || (event.target as Element)?.closest?.('textarea,input,[contenteditable]')) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain',reviewSelection.map(s=>s.text).join('\n'));
}
function onReviewKey(event:KeyboardEvent) {
  if(event.key==='Escape' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='a')) clearReview();
}
const pages = new Map<HTMLElement, { page: number; viewport: PageViewport }>();
export function registerSelectionPage(stage: HTMLElement, page: number, viewport: PageViewport) {
  pages.set(stage, { page, viewport });
  return () => { pages.delete(stage); };
}

function selectedEditorText(): TextMarkupSelection[] {
  const input = document.activeElement;
  let mirror: HTMLElement | undefined;
  let range: Range | undefined;
  let stage: HTMLElement | null = null;
  if (input instanceof HTMLTextAreaElement && input.matches('.original-text-editable') && input.selectionStart !== input.selectionEnd) {
    stage = input.closest('.page-stage');
    mirror = document.createElement('div');
    const style = getComputedStyle(input);
    for (const key of Array.from(style)) mirror.style.setProperty(key, style.getPropertyValue(key));
    mirror.style.visibility = 'hidden'; mirror.style.pointerEvents = 'none';
    mirror.style.whiteSpace = input.wrap === 'off' ? 'pre' : 'pre-wrap';
    mirror.textContent = input.value;
    input.parentElement!.append(mirror);
    mirror.scrollTop = input.scrollTop; mirror.scrollLeft = input.scrollLeft;
    range = document.createRange();
    range.setStart(mirror.firstChild!, input.selectionStart); range.setEnd(mirror.firstChild!, input.selectionEnd);
  } else {
    const selection = window.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) {
      const element = selection.anchorNode?.parentElement?.closest('.original-text-editable');
      if (element) { stage = element.closest('.page-stage'); range = selection.getRangeAt(0); }
    }
  }
  try {
    const entry = stage && pages.get(stage);
    if (!entry || !range || !range.toString().trim()) return [];
    const bounds = stage!.getBoundingClientRect();
    const quadPoints = Array.from(range.getClientRects()).filter(rect => rect.width > .5 && rect.height > .5).flatMap(rect => [
      ...entry.viewport.convertToPdfPoint(rect.left - bounds.left, rect.top - bounds.top),
      ...entry.viewport.convertToPdfPoint(rect.right - bounds.left, rect.top - bounds.top),
      ...entry.viewport.convertToPdfPoint(rect.left - bounds.left, rect.bottom - bounds.top),
      ...entry.viewport.convertToPdfPoint(rect.right - bounds.left, rect.bottom - bounds.top)
    ]);
    return quadPoints.length ? [{ page: entry.page, text: range.toString(), quadPoints }] : [];
  } finally { mirror?.remove(); }
}

/** Read only selected text runs, never the large bounding rectangle of a paragraph. */
export function selectedPdfText(): TextMarkupSelection[] {
  const editor = selectedEditorText();
  if (editor.length) return editor;
  const range = selectedTextRange();
  if (range) return [range];
  if (reviewSelection.length) return reviewSelection;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return [];
  const selected = selection.getRangeAt(0);
  const result: TextMarkupSelection[] = [];
  for (const [container, { page, viewport }] of layers) {
    if (!selected.intersectsNode(container)) continue;
    const origin = container.parentElement!.getBoundingClientRect();
    const fragments: { left: number; top: number; right: number; bottom: number }[] = [];
    const words: string[] = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!selected.intersectsNode(node)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (range.compareBoundaryPoints(Range.START_TO_START, selected) < 0) range.setStart(selected.startContainer, selected.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, selected) > 0) range.setEnd(selected.endContainer, selected.endOffset);
      if (range.collapsed || !range.toString().trim()) continue;
      words.push(range.toString());
      for (const rect of range.getClientRects()) {
        if (rect.width > .5 && rect.height > .5) fragments.push({ left: Math.max(0, rect.left - origin.left), top: Math.max(0, rect.top - origin.top),
          right: Math.min(viewport.width, rect.right - origin.left), bottom: Math.min(viewport.height, rect.bottom - origin.top) });
      }
    }
    fragments.sort((a, b) => a.top - b.top || a.left - b.left);
    const lines: typeof fragments = [];
    for (const rect of fragments) {
      if (rect.right <= rect.left || rect.bottom <= rect.top) continue;
      const height = rect.bottom - rect.top;
      const previous = lines.find(line => Math.abs(line.top - rect.top) < height * .2 && Math.abs(line.bottom - rect.bottom) < height * .2 &&
        rect.left <= line.right + height * .3 && rect.right >= line.left - height * .3);
      if (previous) {
        previous.left = Math.min(previous.left, rect.left); previous.right = Math.max(previous.right, rect.right);
        previous.top = Math.min(previous.top, rect.top); previous.bottom = Math.max(previous.bottom, rect.bottom);
      } else lines.push({ ...rect });
    }
    const quadPoints = lines.flatMap(rect => [
      ...viewport.convertToPdfPoint(rect.left, rect.top), ...viewport.convertToPdfPoint(rect.right, rect.top),
      ...viewport.convertToPdfPoint(rect.left, rect.bottom), ...viewport.convertToPdfPoint(rect.right, rect.bottom)
    ]);
    if (quadPoints.length) result.push({ page, text: words.join(' ').trim(), quadPoints });
  }
  return result;
}

export default function PdfTextSelection({ pdf, sourcePage, page, viewport, retain, reviewing, getSourceBytes, marking, inserting, onMark, onError, onClickMarkup }: {
  retain: Layer["retain"];
  pdf: PDFDocumentProxy; sourcePage: number; page: number; viewport: PageViewport; reviewing: boolean; getSourceBytes: () => Uint8Array; marking: boolean; inserting: boolean;
  onError: (message: string) => void; onClickMarkup: (x: number, y: number) => boolean;
  onMark: (selection: TextMarkupSelection[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [rects,preview]=useState<TextRect[]>([]);
  const drag = useRef<ReturnType<typeof beginReview> | null>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!reviewing) return;
    const clear = () => {
      if (drag.current) drag.current.cancel();
      else if (reviewSelection.some(s=>s.page===page)) clearReview();
      drag.current=null;
    };
    return clear;
  }, [reviewing,marking,inserting,viewport,page]);
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    const container = ref.current!;
    let cancelled = false;
    let layer: TextLayer | undefined;
    let observer: IntersectionObserver | undefined;
    container.replaceChildren();
    container.style.setProperty('--total-scale-factor', String(viewport.scale));
    setEmpty(false);
    void (async () => {
      const pdfPage = await pdf.getPage(sourcePage);
      const content = await pdfPage.getTextContent();
      if (cancelled) return;
      layer = new TextLayer({ textContentSource: content, container, viewport });
      await layer.render();
      if (cancelled) return;
      // Browser fallback fonts can be narrower than the visible PDF run.
      // Use the original advance even for multi-character Arabic runs.
      let index=0;
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const span=layer.textDivs[index++];
        if (span && item.width>0 && !viewport.rotation && !item.transform[1])
          span.dataset.advance=String(item.width*viewport.scale);
      }
      setEmpty(!layer.textContentItemsStr.some(text => text.trim()) && !container.parentElement?.querySelector('.overlay-layer tspan'));
      if (!layers.size) {
        window.addEventListener('pointerdown',onReviewPointer,true);
        window.addEventListener('copy',onReviewCopy,true);
        window.addEventListener('keydown',onReviewKey);
      }
      const entry:Layer={page,viewport,retain,preview,originals:[]};
      layers.set(container,entry);
      if (reviewing) container.dispatchEvent(new Event('reviewready',{bubbles:true}));
      // Keep the normal reading path lightweight. Avoid sending large files
      // through IPC, and never require edit permission just to read text.
      if (reviewing && !viewport.rotation && layer.textContentItemsStr.some(text=>/\p{Script=Arabic}/u.test(text))) {
        observer=new IntersectionObserver(entries=>{
          if (cancelled || !entries.some(item=>item.isIntersecting)) return;
          observer?.disconnect();
          const bytes=getSourceBytes();
          if (bytes.byteLength>64*1024*1024) return;
          void arabicGlyphs(bytes,sourcePage-1).then(data=>{
            if(!cancelled) entry.originals=data;
          });
        });
        observer.observe(container);
      }
    })().catch(cause => { if (!cancelled) onError(`Could not prepare text selection: ${cause instanceof Error ? cause.message : String(cause)}`); });
    return () => {
      cancelled=true;
      observer?.disconnect();
      layer?.cancel();
      const entry=layers.get(container);
      if (entry && painted.has(entry)) clearReview();
      layers.delete(container);
      if(!layers.size) {
        window.removeEventListener('pointerdown',onReviewPointer,true);
        window.removeEventListener('copy',onReviewCopy,true);
        window.removeEventListener('keydown',onReviewKey);
      }
      container.replaceChildren();
    };
  }, [pdf, sourcePage, page, viewport, onError, reviewing, getSourceBytes, retain]);
  return <>
    <div ref={ref} className="pdf-selection-layer" onPointerDown={event => {
      moved.current = false;
      if (inserting) { if (event.button === 0) event.preventDefault(); return; }
      if (!reviewing || event.button!==0 || !event.isPrimary || !layers.has(event.currentTarget)) return;
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      drag.current = beginReview(event.currentTarget,event.clientX,event.clientY);
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      if (!drag.current || !event.isPrimary) return;
      moved.current = drag.current.move(event.clientX,event.clientY);
    }} onPointerUp={event => {
      if (!drag.current || !event.isPrimary) return;
      const {moved:didDrag,result}=drag.current.finish(event.clientX,event.clientY);
      moved.current=didDrag;
      if (moved.current) {
        if(marking) { clearReview(); if(result.length) onMark(result); }
        else reviewSelection=result;
      }
      drag.current=null;
    }} onLostPointerCapture={() => {
      if (drag.current) { drag.current.cancel(); drag.current=null; }
    }} onDoubleClick={event=>{
      if (!reviewing || inserting || moved.current || !layers.has(event.currentTarget)) return;
      const result=reviewDrag(event.currentTarget,event.clientX,event.clientY)(event.clientX,event.clientY,true);
      if(marking) { clearReview(); if(result.length) onMark(result); }
      else reviewSelection=result;
    }} onDragStart={event => event.preventDefault()} onClick={event => {
      event.stopPropagation();
      if (moved.current) return;
      if (inserting) {
        const layer = event.currentTarget;
        const origin = layer.parentElement!.getBoundingClientRect();
        if (onClickMarkup(event.clientX - origin.left, event.clientY - origin.top)) return;
        const range = document.caretRangeFromPoint(event.clientX, event.clientY);
        const caret = range?.getBoundingClientRect();
        const nearText = range && layer.contains(range.startContainer) && caret && caret.height > 0 &&
          Math.abs(caret.left - event.clientX) < caret.height && event.clientY >= caret.top && event.clientY <= caret.bottom;
        const x = (nearText ? caret.left : event.clientX) - origin.left;
        const height = nearText ? caret.height : 12 * viewport.scale;
        const top = (nearText ? caret.top : event.clientY - height / 2) - origin.top;
        const halfWidth = .8 * viewport.scale;
        const quadPoints = [top, top + height].flatMap(y =>
          [x - halfWidth, x + halfWidth].flatMap(edge => viewport.convertToPdfPoint(edge, y)));
        onMark([{ page, text: '', quadPoints }]);
        return;
      }
      if (window.getSelection()?.isCollapsed) {
        const origin = event.currentTarget.parentElement!.getBoundingClientRect();
        onClickMarkup(event.clientX - origin.left, event.clientY - origin.top);
      }
    }} />
    {rects.length>0 && <div className="review-selection" aria-hidden="true">
      {rects.map(({left,top,right,bottom},index)=><span key={index} style={{left,top,width:right-left,height:bottom-top}}/>)}
    </div>}
    {empty && marking && <span className="markup-no-text" role="status">{t("No selectable text on this page")}</span>}
  </>;
}
