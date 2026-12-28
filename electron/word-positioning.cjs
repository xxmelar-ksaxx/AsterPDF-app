const { BuilderElement, TextRun } = require('docx');
const rtl = text => /\p{Script=Arabic}|\p{Script=Hebrew}/u.test(text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, ''));
const xml = (name, attrs = {}, children = []) => new BuilderElement({
  name, attributes: Object.fromEntries(Object.entries(attrs).map(([key, value]) => [key, { key, value }])), children
});
const emu = points => Math.round(points * 12700);

// PDF producers may split a number, its separators and the surrounding
// parentheses into different objects. Keep the entire numeric span LTR.
const numberPart = /^[\p{Nd}.,\u066b\u066c+\-−/%٪:\s]+$/u;
function logicalRuns(runs) {
  const out = [];
  const text = runs.map(run => run.text).join('');
  const mirrored = /^[^()]*\)[^()]+\(/u.test(text);
  for (let start = 0; start < runs.length;) {
    const run = runs[start];
    if (!numberPart.test(run.text)) {
      out.push(mirrored ? { ...run, text: run.text.replace(/[()]/g, c => c === '(' ? ')' : '(') } : run);
      start++;
      continue;
    }
    let end = start + 1;
    while (end < runs.length && numberPart.test(runs[end].text)) end++;
    const span = runs.slice(start, end).sort((a,b) => a.box[0] - b.box[0]);
    if (span.length > 1 && span.every(r => r.font === run.font && r.color === run.color && Math.abs(r.size - run.size) < .1)) {
      // Adjacent values can share a baseline and font. Never turn a visible
      // space between two figures into a new number when combining fragments.
      const value = span.map((part, index) => {
        const previous = span[index - 1];
        const gap = previous && part.box[0] - previous.box[2];
        return gap > run.size * .15 && /\p{Nd}$/u.test(previous.text) && /^\p{Nd}/u.test(part.text)
          ? ' ' + part.text : part.text;
      }).join('');
      out.push({ ...run, text: value, box: [span[0].box[0], Math.min(...span.map(r => r.box[1])),
        span.at(-1).box[2], Math.max(...span.map(r => r.box[3]))] });
    } else out.push(...span);
    start = end;
  }
  return out;
}

// Some PDFs paint vowels in separate objects with their own baselines.
// Attach them before line grouping, or a single fatha can split a frame.
function attachArabicMarks(runs) {
  const marks = runs.filter(r => /^[\u064b-\u065f\u0670]+$/u.test(r.text.trim()));
  if (!marks.length) return runs;
  const attached = new Set(), additions = new Map();
  const bases = runs.filter(r => r.spans && r.baseline && /\p{Script=Arabic}/u.test(r.text));
  for (const mark of marks) {
    const x = (mark.box[0] + mark.box[2]) / 2, y = (mark.box[1] + mark.box[3]) / 2;
    const below = /[\u064d\u0650\u0655\u0656\u065c\u065f]/u.test(mark.text);
    let best, distance = Infinity;
    for (const run of bases) {
      const [left,,right] = run.box, size = run.size;
      if (run.color !== mark.color || x < left - .12 * size || x > right + .12 * size ||
          y < run.baseline[1] - 1.22 * size || y > run.baseline[1] + .5 * size) continue;
      const letters = Array.from(run.text.trim());
      run.spans.forEach((span, index) => {
        if (!span || !/^\p{Script=Arabic}$/u.test(letters[index]) || !/\p{L}/u.test(letters[index])) return;
        const a = left + span[0] * (right - left), b = left + span[1] * (right - left);
        if (x < a - .12 * size || x > b + .12 * size) return;
        const score = Math.abs(x - (a+b)/2) + .5 * Math.abs(y - run.baseline[1] - (below ? .22 : -.8) * size);
        if (score < distance) { best = {run, index}; distance = score; }
      });
    }
    if (!best) continue;
    attached.add(mark);
    const {run, index} = best;
    if (!additions.has(run)) additions.set(run, Array.from(run.text.trim()));
    additions.get(run)[index] += mark.text.trim();
  }
  return runs.filter(run => !attached.has(run)).map(run => additions.has(run)
    ? { ...run, text: run.text.replace(run.text.trim(), () => additions.get(run).join('')) } : run);
}

function matchingArabic(a, b) {
  return a.font === b.font && a.color === b.color && a.bold === b.bold && Math.abs(a.size - b.size) < .1 &&
    /[\p{Script=Arabic}\u0640]\p{M}*\s*$/u.test(a.text) && /^\s*[\p{Script=Arabic}\u0640]/u.test(b.text);
}

// A PDF may switch text objects inside a connected word. Shape the entire
// span in Word, since measuring the individual pieces uses isolated forms.
function joinArabic(runs) {
  const result = [];
  for (const run of runs) {
    const previous = result.at(-1);
    const gap = previous && previous.box[0] - run.box[2];
    if (previous && matchingArabic(previous, run) && gap >= -.14 * run.size && gap <= .55 * run.size) {
      // A tatweel is a joining stroke. Discard synthetic extraction
      // spaces where the producer switches objects inside the word.
      const connected = /\u0640\s*$/u.test(previous.text) || /^\s*\u0640/u.test(run.text);
      const space = !connected && (gap > .15 * run.size || (gap >= 0 && (/\s$/.test(previous.text) || /^\s/.test(run.text))));
      result[result.length - 1] = { ...previous,
        text: previous.text.trimEnd() + (space ? ' ' : '') + run.text.trimStart(),
        box: [run.box[0], Math.min(previous.box[1], run.box[1]), previous.box[2], Math.max(previous.box[3], run.box[3])] };
    } else result.push(run);
  }
  return result;
}

function positionedLines(runs, cell = false) {
  const rows = [];
  for (const run of [...attachArabicMarks(runs)].sort((a, b) => (a.baseline?.[1] ?? a.box[3]) - (b.baseline?.[1] ?? b.box[3]))) {
    const baseline = run.baseline?.[1] ?? run.box[3];
    let row = rows.find(item => Math.abs(item.baseline - baseline) <= Math.max(.8, Math.min(item.size, run.size) * .12));
    if (!row) { row = { baseline, size: run.size, runs: [] }; rows.push(row); }
    row.runs.push(run);
  }
  return rows.flatMap(row => {
    const groups = [];
    for (const run of row.runs.sort((a, b) => a.box[0] - b.box[0])) {
      const previous = groups.at(-1)?.at(-1);
      // Join only adjacent fragments; preserve separated objects' positions.
      const gap = previous ? run.box[0] - previous.box[2] : Infinity;
      const overlap = previous && matchingArabic(run, previous) ? Math.max(1, run.size * .14) : 1;
      if (!previous || (!cell && (gap > Math.max(2, Math.min(previous.size, run.size) * .6) || gap < -overlap))) groups.push([]);
      groups.at(-1).push(run);
    }
    return groups.map(group => {
      const direction = group.some(run => rtl(run.text));
      const sorted = [...group].sort((a, b) => direction ? b.box[0] - a.box[0] : a.box[0] - b.box[0]);
      const ordered = direction ? joinArabic(logicalRuns(sorted)) : sorted;
      // PDF text objects often contain a layout space outside their ink box.
      ordered[0] = { ...ordered[0], text: ordered[0].text.trimStart() };
      ordered[ordered.length - 1] = { ...ordered.at(-1), text: ordered.at(-1).text.trimEnd() };
      return { runs: ordered, rtl: direction, baseline: row.baseline,
        box: [Math.min(...group.map(run => run.box[0])), Math.min(...group.map(run => run.box[1])),
          Math.max(...group.map(run => run.box[2])), Math.max(...group.map(run => run.box[3]))] };
    });
  });
}

// Infer text frames from shared edges and baseline spacing. Comparing each
// line to the first one prevents drifting across columns. Keep standalone
// numbers, table-like labels and captions individually movable.
function textFrames(lines) {
  const frames = [];
  for (const line of lines) {
    const size = Math.max(...line.runs.map(r => r.size));
    const center = (line.box[0] + line.box[2]) / 2;
    const width = line.box[2] - line.box[0];
    const prose = width >= size * 2 && line.runs.some(r => /\p{L}/u.test(r.text));
    let match;
    if (prose) for (let i = frames.length - 1; i >= 0; i--) {
      const frame = frames[i], first = frame.lines[0], previous = frame.lines.at(-1);
      const gap = line.baseline - previous.baseline;
      if (!frame.prose || gap < size * .87 || gap > size * 2.2 || line.rtl !== first.rtl ||
          Math.abs(size - frame.size) > frame.size * .18) continue;
      const tolerance = Math.max(2, size * .4);
      const edges = frame.edges.filter(edge => Math.abs((edge === 1 ? center : line.box[edge]) -
        (edge === 1 ? frame.center : first.box[edge])) <= tolerance);
      if (!edges.length) continue;
      // A wider line must not extend the frame through another column.
      const left = Math.min(frame.left, line.box[0]), right = Math.max(frame.right, line.box[2]);
      if (lines.some(other => other !== line && other.baseline >= first.baseline - .5 &&
        other.baseline <= line.baseline + .5 && other.box[0] < right && other.box[2] > left &&
        !frame.members.has(other))) continue;
      match = frame;
      frame.edges = edges; frame.left = left; frame.right = right;
      break;
    }
    if (match) {
      match.lines.push(line);
      match.members.add(line);
    } else frames.push({ size, center, lines: [line], members: new Set([line]), left: line.box[0], right: line.box[2], edges: [0,1,2], prose });
  }
  return frames;
}

function paint(color) {
  return color ? xml('a:solidFill', {}, [xml('a:srgbClr', { val: color.rgb }, color.alpha === 255 ? [] :
    [xml('a:alpha', { val: Math.round(100000 * color.alpha / 255) })])]) : xml('a:noFill');
}

function geometry(item, cx, cy) {
  if (!item.commands) return xml('a:prstGeom', { prst: 'rect' }, [xml('a:avLst')]);
  const path = item.commands.map(({ kind, points }) => xml('a:' + kind, {}, points.map(([x,y]) =>
    xml('a:pt', { x: emu(x - item.x), y: emu(y - item.y) }))));
  return xml('a:custGeom', {}, [xml('a:avLst'), xml('a:gdLst'), xml('a:ahLst'), xml('a:cxnLst'),
    xml('a:rect', { l: 'l', t: 't', r: 'r', b: 'b' }),
    xml('a:pathLst', {}, [xml('a:path', { w: cx, h: cy, fill: item.fill ? 'norm' : 'none', stroke: item.stroke ? 1 : 0 }, path)])]);
}

// All anchors use physical page coordinates. Bidi text only affects paragraphs inside the box.
function positionedShape(item, id, paragraphs) {
  const { x, y, width, height } = item;
  const cx = Math.max(1, emu(width)), cy = Math.max(1, emu(height));
  const shape = [
    xml('wps:cNvSpPr', paragraphs ? { txBox: 1 } : {}),
    xml('wps:spPr', {}, [
      xml('a:xfrm', {}, [xml('a:off', { x: 0, y: 0 }), xml('a:ext', { cx, cy })]),
      geometry(item, cx, cy), paint(item.fill),
      xml('a:ln', { w: emu(item.weight || 0), cap: ['flat','rnd','sq'][item.cap] || 'flat' },
        [paint(item.stroke), xml(['a:miter','a:round','a:bevel'][item.join] || 'a:miter')])
    ])
  ];
  if (paragraphs) shape.push(xml('wps:txbx', {}, [xml('w:txbxContent', {}, paragraphs)]));
  shape.push(xml('wps:bodyPr', { wrap: 'square', lIns: 0, tIns: 0, rIns: 0, bIns: 0, anchor: 't',
    vertOverflow: 'overflow', horzOverflow: 'overflow' }, [xml('a:noAutofit')]));
  const uri = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
  return new TextRun({ children: [xml('w:drawing', {}, [
    xml('wp:anchor', { distT: 0, distB: 0, distL: 0, distR: 0, simplePos: 0,
      relativeHeight: id, behindDoc: item.behind ? 1 : 0, locked: 0, layoutInCell: 0, allowOverlap: 1 }, [
      xml('wp:simplePos', { x: 0, y: 0 }),
      xml('wp:positionH', { relativeFrom: 'page' }, [xml('wp:posOffset', {}, [String(emu(x))])]),
      xml('wp:positionV', { relativeFrom: 'page' }, [xml('wp:posOffset', {}, [String(emu(y))])]),
      xml('wp:extent', { cx, cy }), xml('wp:effectExtent', { l: 0, t: 0, r: 0, b: 0 }),
      xml('wp:wrapNone'), xml('wp:docPr', { id, name: 'PDF ' + (paragraphs ? 'text ' : 'shape ') + id }),
      xml('wp:cNvGraphicFramePr'),
      xml('a:graphic', { 'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main' }, [
        xml('a:graphicData', { uri }, [xml('wps:wsp', { 'xmlns:wps': uri }, shape)])
      ])
    ])
  ])] });
}

module.exports = { textFrames, positionedLines, positionedShape, rtl };
