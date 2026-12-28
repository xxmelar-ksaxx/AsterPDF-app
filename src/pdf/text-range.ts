import { rowParts, type Paragraph } from './paragraphs';

type Point = { x: number; y: number };
export type TextRect = { left: number; top: number; right: number; bottom: number };
type Glyph = { text: string; left: number; right: number; rtl: boolean };
export type SelectionLine = {glyphs: Glyph[]; top: number; bottom: number};
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// Coordinates are displayed page points. PDFium provides the actual ink spans,
// including kerning and ligatures. Tagged replacement text can lack glyph data.
export function nativeLines(block: Pick<Paragraph,'rows'|'rtl'>): SelectionLine[] {
  return (block.rows || []).map(row => {
    const size = row.fragments[0].size;
    const glyphs: Glyph[] = [];
    for (const part of rowParts(row, Boolean(block.rtl))) {
      const text = part.source.text.trim();
      const segments = Array.from(segmenter.segment(text));
      const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text) && /\p{L}/u.test(text);
      let offset = 0;
      segments.forEach(({segment}, i) => {
        const count = Array.from(segment).length;
        const boxes = part.source.spans?.slice(offset, offset+count).filter(b => !!b);
        offset += count;
        const index = rtl ? segments.length-1-i : i;
        const from = boxes?.length ? Math.min(...boxes.map(b=>b[0])) : index/segments.length;
        const to = boxes?.length ? Math.max(...boxes.map(b=>b[1])) : (index+1)/segments.length;
        const left = part.left + from*(part.right-part.left), right = part.left + to*(part.right-part.left);
        const last = glyphs.at(-1);
        if (last && Math.abs(last.left-left)<.001 && Math.abs(last.right-right)<.001) last.text += segment;
        else glyphs.push({text: (i===0 && part.space ? ' ' : '') + segment, left, right, rtl});
      });
    }
    return {glyphs, top:row.baseline-size*.82, bottom:row.baseline+size*.22};
  }).filter(line => line.glyphs.length);
}

export function textRange(block: Pick<Paragraph,'rows'|'rtl'>, start: Point, added: SelectionLine[] = []) {
  const lines = nativeLines(block);
  lines.push(...added);
  lines.sort((a,b)=>a.top-b.top);
  if (!lines.length) return;
  const caret = ({x,y}: Point) => {
    const distance = (i:number) => Math.abs(y-(lines[i].top+lines[i].bottom)/2);
    let line = 0;
    for (let i=1;i<lines.length;i++) if (distance(i)<distance(line)) line=i;
    const {glyphs} = lines[line];
    let best = Infinity, index = 0;
    glyphs.forEach(({left,right,rtl},i) => {
      const d = Math.max(0,left-x,x-right);
      if (d < best) {
        best = d;
        index = i + Number((x > (left+right)/2) !== rtl);
      }
    });
    return {line,index};
  };
  const anchor = caret(start);
  return (end:Point) => {
    const focus = caret(end);
    const [a,b] = [anchor,focus].sort((p,q)=>p.line-q.line || p.index-q.index);
    const rects: TextRect[] = [], words: string[] = [];
    for (let i=a.line;i<=b.line;i++) {
      const {glyphs,top,bottom} = lines[i];
      const selected = glyphs.slice(i===a.line?a.index:0, i===b.line?b.index:undefined);
      if (!selected.length) continue;
      words.push(selected.map(g=>g.text).join('').trim());
      let rect: TextRect | undefined;
      for (const {left,right} of selected.sort((p,q)=>p.left-q.left)) {
        if (!rect || left-rect.right > (bottom-top)*.65) {
          rect = {left,right,top,bottom};
          rects.push(rect);
        } else rect.right = Math.max(rect.right,right);
      }
    }
    return {rects,text:words.join('\n').trim()};
  };
}
