import type { PageViewport } from 'pdfjs-dist';
import type { OriginalPdfText } from '../types';
import { nativeLines, type SelectionLine, type TextRect } from '../pdf/text-range';
import { overlayLines } from './useTextRange';

type Point = { x: number; y: number };
type Run = TextRect & { rtl: boolean; read: () => SelectionLine['glyphs'] };
type Row = TextRect & { runs: Run[]; band:number };
const graphemes = new Intl.Segmenter(undefined, { granularity:'grapheme' });
const words = new Intl.Segmenter(undefined, { granularity:'word' });
const center = (row:Pick<TextRect, "top" | "bottom">) => (row.top+row.bottom)/2;
const height = (row:TextRect) => row.bottom-row.top;

// Browser selection follows PDF drawing order. Group visual neighbors first,
// then measure only the runs on lines touched by this gesture.
function readRows(layer:HTMLElement, viewport:PageViewport, originals:OriginalPdfText[]) {
  const stage = layer.parentElement!;
  const origin = stage.getBoundingClientRect();
  const runs:Run[] = [];
  // Use the same glyph boundaries as Edit for split Arabic ligatures. Match
  // both edges and the baseline so unrelated runs keep their PDF.js geometry.
  const native = originals.flatMap(source=>{
    if (!source.spans?.length || !/\p{Script=Arabic}/u.test(source.text)) return [];
    const [left]=viewport.convertToViewportPoint(source.box[0],source.box[1]);
    const [right]=viewport.convertToViewportPoint(source.box[2],source.box[3]);
    const [,baseline]=viewport.convertToViewportPoint(source.matrix[4],source.matrix[5]);
    const size=source.fontSize*source.matrix[3]*viewport.scale;
    if (left>=right || size<=0 || source.matrix[1]!==0) return [];
    return [{left,right,baseline,size,source}];
  });
  for (const span of layer.querySelectorAll<HTMLElement>('span[role="presentation"]')) {
    const node=span.firstChild;
    if (!(node instanceof Text) || !node.data.trim()) continue;
    const box=span.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const left=box.left-origin.left, rtl=span.dir==='rtl';
    const width=Number(span.dataset.advance) || box.width;
    const match=rtl && native.find(part=>Math.abs(part.left-left)<box.height*.35 &&
      Math.abs(part.right-left-width)<box.height*.35 && Math.abs(part.baseline+origin.top-center(box))<box.height*.8 &&
      Math.abs(part.size-box.height)<box.height*.3);
    if(match){
      const {baseline,size}=match;
      const right=Math.max(match.right,left+width);
      const row={left,right,baseline,fragments:[match]};
      runs.push({left:Math.min(left,match.left),right,top:baseline-size*.82,bottom:baseline+size*.22,rtl,
        read:()=>nativeLines({rows:[row],rtl})[0].glyphs});
      continue;
    }
    let cache:SelectionLine['glyphs'] | undefined;
    runs.push({left,right:left+width,top:box.top-origin.top,bottom:box.bottom-origin.top,rtl,read:()=>{
      if (cache) return cache;
      const range=document.createRange(), x=span.getBoundingClientRect().left;
      cache=[];
      for (const {index,segment} of graphemes.segment(node.data)) {
        range.setStart(node,index);
        range.setEnd(node,index+segment.length);
        const rect=range.getBoundingClientRect();
        if (!rect.width) continue;
        const direction=/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(segment) && /\p{L}/u.test(segment)
          ? true : /[\p{L}\p{N}]/u.test(segment) ? false : rtl;
        cache.push({text:segment,left:left+(rect.left-x)*width/box.width,right:left+(rect.right-x)*width/box.width,rtl:direction});
      }
      return cache;
    }});
  }
  for (const {top,bottom,glyphs} of overlayLines(stage,null,1)) {
    runs.push({top,bottom,left:Math.min(...glyphs.map(g=>g.left)),right:Math.max(...glyphs.map(g=>g.right)),
      rtl:glyphs[0].rtl,read:()=>glyphs});
  }
  const bands:Run[][]=[];
  for (const run of runs.sort((a,b)=>center(a)-center(b))) {
    const band=bands.at(-1);
    if (band && center(run)-center(band[0]) < .38*Math.min(height(run),height(band[0]))) band.push(run);
    else bands.push([run]);
  }
  const rows:Row[]=[];
  for (const [index,band] of bands.entries()) {
    let row:Row | undefined;
    const first=rows.length;
    for (const run of band.sort((a,b)=>a.left-b.left)) {
      if (!row || run.left-row.right>1.35*Math.min(height(row),height(run))) {
        row={...run,runs:[run],band:index};
        rows.push(row);
      } else {
        row.runs.push(run);
        row.right=Math.max(row.right,run.right);
        row.top=Math.min(row.top,run.top);
        row.bottom=Math.max(row.bottom,run.bottom);
      }
    }
    if (rows.length-first>1 && band.some(r=>r.rtl)) rows.push(...rows.splice(first).reverse());
  }
  return rows;
}

function measure(row:Row):SelectionLine {
  const rtl=row.runs.some(run=>run.rtl);
  const glyphs:SelectionLine['glyphs']=[];
  let previous:Run | undefined;
  for (const run of rtl ? [...row.runs].reverse() : row.runs) {
    const chars=run.read();
    if (!chars.length) continue;
    const gap=previous ? Math.max(run.left-previous.right,previous.left-run.right) : 0;
    if (gap>height(row)*.14 && !/\s$/.test(glyphs.at(-1)?.text ?? '') && !/^\s/.test(chars[0].text))
      glyphs.push({...chars[0],text:' '+chars[0].text},...chars.slice(1));
    else glyphs.push(...chars);
    previous=run;
  }
  return {top:row.top,bottom:row.bottom,glyphs};
}

// Resolve the line vertically first. A short heading or last line should
// still be reachable from the margin, even beside a much longer line.
function nearest(rows:Row[],point:Point) {
  let best=0, dy=Infinity, dx=Infinity;
  rows.forEach((row,index)=>{
    const vertical=Math.abs(center(row)-point.y);
    const horizontal=Math.max(0,row.left-point.x,point.x-row.right);
    if (row.band===rows[best].band ? horizontal<dx : vertical<dy) {
      best=index;
      dy=vertical;
      dx=horizontal;
    }
  });
  return best;
}

type Glyphs=SelectionLine['glyphs'];
function caret(row:Row,glyphs:Glyphs,x:number) {
  const rtl=row.runs.some(run=>run.rtl);
  if (x<=row.left) return rtl ? glyphs.length : 0;
  if (x>=row.right) return rtl ? 0 : glyphs.length;
  let best=Infinity, index=0;
  glyphs.forEach((glyph,i)=>{
    const distance=Math.max(0,glyph.left-x,x-glyph.right);
    if (distance>=best) return;
    best=distance;
    index=i+Number((x>(glyph.left+glyph.right)/2)!==glyph.rtl);
  });
  return index;
}

function wordAt(glyphs:Glyphs,x:number) {
  let index=0, position=0;
  for(const segment of words.segment(glyphs.map(g=>g.text).join(''))) {
    const begin=index;
    while(index<glyphs.length && position<segment.index+segment.segment.length)
      position+=glyphs[index++].text.length;
    if (segment.isWordLike && glyphs.slice(begin,index).some(g=>x>=g.left && x<=g.right))
      return [begin,index];
  }
}

export function reviewPage(layer:HTMLElement, viewport:PageViewport, originals:OriginalPdfText[]) {
  const rows=readRows(layer,viewport,originals);
  const cache=new Map<Row,Glyphs>();
  const read=(row:Row)=>{
    let glyphs=cache.get(row);
    if (!glyphs) { glyphs=measure(row).glyphs; cache.set(row,glyphs); }
    return glyphs;
  };
  const endpoint=(point:Point|null,begin:boolean)=>{
    if (point ? point.y<rows[0].top : begin) return {line:0,index:0};
    const last=rows.length-1;
    if (!point || point.y>rows[last].bottom) return {line:last,index:read(rows[last]).length};
    const line=nearest(rows,point);
    return {line,index:caret(rows[line],read(rows[line]),point.x)};
  };
  return (start:Point | null,end:Point | null,word=false) => {
    if (!rows.length) return;
    const [a,b]=[endpoint(start,true),endpoint(end,false)].sort((p,q)=>p.line-q.line || p.index-q.index);
    const first=rows[a.line],last=rows[b.line];
    if (word && start) {
      if (start.y<first.top || start.y>first.bottom) return;
      const bounds=wordAt(read(first),start.x);
      if (!bounds) return;
      [a.index,b.index]=bounds;
    }
    // Only constrain a drag to one column if both ends are in that
    // column. Page boundaries select every intervening column.
    const left=Math.min(first.left,last.left), right=Math.max(first.right,last.right);
    const column=start && end && first.right>last.left && first.left<last.right &&
      Math.min(start.y,end.y)>=rows[0].top && Math.max(start.y,end.y)<=rows[rows.length-1].bottom;
    const rects:TextRect[]=[], text:string[]=[];
    for(let i=a.line;i<=b.line;i++) {
      const row=rows[i];
      const split=rows[i-1]?.band===row.band || rows[i+1]?.band===row.band;
      if (column && split && (row.right<=left || row.left>=right)) continue;
      const glyphs=read(row);
      const from=i===a.line ? a.index : 0, to=i===b.line ? b.index : glyphs.length;
      if (from>=to) continue;
      const part=glyphs.slice(from,to);
      text.push(part.map(g=>g.text).join('').trim());
      // Full lines use PDF bounds, independent of fallback font metrics,
      // bidi punctuation, and the pointer's horizontal position.
      const {top,bottom}=row;
      if (from===0 && to===glyphs.length) {
        rects.push({left:row.left,right:row.right,top,bottom});
        continue;
      }
      let rect:TextRect|undefined;
      for (const {left,right} of part.sort((p,q)=>p.left-q.left)) {
        if (!rect || left-rect.right>height(row)*.65) {
          rect={left,right,top,bottom};
          rects.push(rect);
        } else rect.right=Math.max(rect.right,right);
      }
    }
    return {rects,text:text.join('\n').trim()};
  };
}
