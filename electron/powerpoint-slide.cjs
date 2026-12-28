const { rtl } = require('./word-positioning.cjs');
const emu = points => Math.round(points * 12700);
const pts = points => Math.max(0, Math.round(points * 100));
const escape = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const noFill = '<a:noFill/>';
const paint = color => color ? `<a:solidFill><a:srgbClr val="${color.rgb}"><a:alpha val="${Math.round(100000 * (color.alpha ?? 255) / 255)}"/></a:srgbClr></a:solidFill>` : noFill;
const rect = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
const idTag = (id, type) => `<p:cNvPr id="${id}" name="${type} ${id-1}"/>`;

function geometry(item) {
  const commands = item.commands.map(({kind, points}) => {
    const values = points.map(([x,y])=>`<a:pt x="${emu(x-item.x)}" y="${emu(y-item.y)}"/>`).join('');
    return `<a:${kind}>${values}</a:${kind}>`;
  }).join('');
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/>
    <a:pathLst><a:path w="${emu(item.width)}" h="${emu(item.height)}" fill="${item.fill?'norm':'none'}" stroke="${Number(!!item.stroke)}">${commands}</a:path></a:pathLst></a:custGeom>`;
}

function graphic(item, id, transform, picture) {
  const position = transform(item.x,item.y,item.width,item.height);
  if (item.data) return `<p:pic><p:nvPicPr>${idTag(id,'Picture')}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="${picture(item.data)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr>${position}${rect}</p:spPr></p:pic>`;
  const cap = ['flat','rnd','sq'][item.cap] || 'flat';
  const join = ['<a:miter lim="800000"/>','<a:round/>','<a:bevel/>'][item.join] || '';
  return `<p:sp><p:nvSpPr>${idTag(id,'Shape')}<p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr>${position}${geometry(item)}${paint(item.fill)}<a:ln w="${emu(item.weight)}" cap="${cap}">${paint(item.stroke)}${join}</a:ln></p:spPr></p:sp>`;
}

function runs(line) {
  return line.runs.map((run,i)=>{
    const font = escape(run.word?.family || run.font.replace(/^[A-Z]{6}\+/,'') || 'Arial');
    const prior = line.runs[i-1];
    const gap = !prior ? 0 : line.rtl ? prior.box[0]-run.box[2] : run.box[0]-prior.box[2];
    const space = prior && gap > Math.min(run.size,prior.size)*.15 && !/\s$/.test(prior.text) && !/^\s/.test(run.text);
    // PowerPoint has no Word-style horizontal scale. Fit the type size
    // to the measured advance without inserting spaces in joined Arabic.
    const size = (run.word?.size || run.size) * (run.word?.scale || 100) / 100;
    const lang = rtl(run.text) ? (/\p{Script=Hebrew}/u.test(run.text) ? 'he-IL' : 'ar-SA') : 'en-US';
    const bold = run.word?.bold ?? (run.bold || /bold|black/i.test(run.font));
    const italic = run.word?.italic ?? /italic|oblique/i.test(run.font);
    return `<a:r><a:rPr lang="${lang}" sz="${Math.max(100,Math.min(400000,pts(size)))}" b="${Number(bold)}" i="${Number(italic)}" dirty="0">
      ${paint({rgb:run.color})}<a:latin typeface="${font}"/><a:ea typeface="${font}"/><a:cs typeface="${font}"/></a:rPr>
      <a:t>${space?' ':''}${escape(run.text)}</a:t></a:r>`;
  }).join('');
}

// Coordinates stay physical, including for right-to-left paragraphs.
function leading(lines) {
  const first = lines[0];
  if (!first) return { height:0, top:0 };
  const run = first.runs.reduce((a,b)=>a.size>b.size?a:b);
  const height = lines.length > 1 ? lines[1].baseline - first.baseline : run.size;
  // DrawingML's fixed spacing includes the descender below the baseline.
  // Using the same leading on the first two lines prevents a short first gap.
  const metrics = run.word;
  const ratio = metrics ? Math.min(.77, metrics.ascent / (metrics.ascent + metrics.descent)) : .77;
  return { height, top: first.baseline - height * ratio };
}

function paragraphs(lines, left, right, firstHeight, cell = false) {
  return lines.map((line,i)=>{
    const start = line.rtl ? line.runs.at(-1) : line.runs[0];
    const end = line.rtl ? line.runs[0] : line.runs.at(-1);
    const l = line.box[0] - left - (start.word?.leftBearing || 0);
    const r = right - line.box[2] - (end.word?.rightBearing || 0);
    const align = cell && Math.abs(l-r)<1 ? 'ctr' : (cell ? r<l : line.rtl) ? 'r' : 'l';
    const spacing = Math.max(1, i ? line.baseline - lines[i-1].baseline : firstHeight);
    const margin = align==='l' ? l : align==='r' ? r : 0;
    const fromStart = line.rtl ? align==='r' : align==='l';
    return `<a:p><a:pPr marL="${emu(fromStart ? Math.max(0,margin) : 0)}" marR="${emu(fromStart ? 0 : Math.max(0,margin))}" indent="0" algn="${align}" rtl="${Number(line.rtl)}">
      <a:lnSpc><a:spcPts val="${pts(spacing)}"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft>
      <a:buNone/></a:pPr>${runs(line)}</a:p>`;
  }).join('') || '<a:p/>';
}

function textBox(frame, id, transform) {
  const { lines, size } = frame;
  const { top, height } = leading(lines);
  const bottom = lines.at(-1).baseline + height * .35;
  const left = frame.left - size * .2, right = frame.right + size * .2;
  return `<p:sp><p:nvSpPr>${idTag(id,'Text')}<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr>${transform(left,top,right-left,bottom-top)}${rect}${noFill}<a:ln>${noFill}</a:ln></p:spPr>
    <p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr>
    <a:lstStyle/>${paragraphs(lines,left,right,height)}</p:txBody></p:sp>`;
}

function tableShape(table, id, transform) {
  const { xs, ys, cells } = table;
  const [x,y,right,bottom] = table.box;
  const grid = xs.slice(1).map((v,c)=>`<a:gridCol w="${emu(v-xs[c])}"/>`).join('');
  const border = table.nativeBorders ? paint({rgb:table.border?.color || '808080'}) : noFill;
  const borders = ['L','R','T','B'].map(side=>`<a:ln${side} w="${emu((table.border?.size || 6)/8)}">${border}</a:ln${side}>`).join('');
  const rows = ys.slice(1).map((v,r)=>{
    const columns = xs.slice(1).map((_,c)=>{
      const cell = cells.find(t=>t.r0<=r && r<t.r1 && t.c0<=c && c<t.c1);
      const h = c>cell.c0, v = r>cell.r0;
      const colSpan = h ? 'hMerge="1"' : `gridSpan="${cell.c1-c}"`;
      const rowSpan = v ? 'vMerge="1"' : `rowSpan="${cell.r1-r}"`;
      const { height, top } = leading(cell.lines);
      const margin = h || v ? 0 : Math.max(0, top - ys[r]);
      const text = h || v ? '<a:p/>' : paragraphs(cell.lines,xs[c],xs[cell.c1],height,true);
      return `<a:tc ${colSpan} ${rowSpan}><a:txBody><a:bodyPr wrap="none"/><a:lstStyle/>${text}</a:txBody>
        <a:tcPr marL="0" marR="0" marT="${emu(margin)}" marB="0" anchor="t">${borders}${noFill}</a:tcPr></a:tc>`;
    }).join('');
    return `<a:tr h="${emu(v-ys[r])}">${columns}</a:tr>`;
  }).join('');
  return `<p:graphicFrame><p:nvGraphicFramePr>${idTag(id,'Table')}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
    ${transform(x,y,right-x,bottom-y,'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
    <a:tbl><a:tblPr/><a:tblGrid>${grid}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function slideContents({artwork,frames,tables}, dx, dy, picture) {
  let id = 1;
  const transform = (x,y,w,h,prefix='a') => `<${prefix}:xfrm><a:off x="${emu(dx+x)}" y="${emu(dy+y)}"/><a:ext cx="${Math.max(1,emu(w))}" cy="${Math.max(1,emu(h))}"/></${prefix}:xfrm>`;
  return [
    ...artwork.map(item=>graphic(item, ++id, transform, picture)),
    ...frames.map(frame=>textBox(frame, ++id, transform)),
    ...tables.map(table=>tableShape(table, ++id, transform))
  ].join('');
}

module.exports = { slideContents };
