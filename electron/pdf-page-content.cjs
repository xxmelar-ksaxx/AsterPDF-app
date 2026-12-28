const { conversionTextRuns } = require('./original-text.cjs');
const { readTextGroup, textGroupObjects } = require('./shaped-text.cjs');
const { detectTables } = require('./word-layout.cjs');
const { vectorPath } = require('./word-artwork.cjs');
const cleanText = text => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const multiply = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]
];

function inspectPage(engine, page, width, height, hideExportedContent = true, pageScale = 1) {
  const memory = engine.pdfium, ptr = memory.wasmExports.malloc(96);
  const deviceWidth = Math.max(1, Math.round(width * 20)), deviceHeight = Math.max(1, Math.round(height * 20));
  const point = (x, y) => {
    if (!engine.FPDF_PageToDevice(page, 0, 0, deviceWidth, deviceHeight, 0, x, y, ptr + 64, ptr + 68))
      throw new Error('Could not read PDF page coordinates.');
    return [memory.getValue(ptr + 64, 'i32') * width / deviceWidth, memory.getValue(ptr + 68, 'i32') * height / deviceHeight];
  };
  const textPage = engine.FPDFText_LoadPage(page);
  if (!textPage) { memory.wasmExports.free(ptr); throw new Error('Could not read PDF text.'); }
  try {
    const symbols = new Set();
    const runs = conversionTextRuns(engine, textPage, hideExportedContent).flatMap(run => {
      const corners = [[run.box[0], run.box[1]], [run.box[2], run.box[1]], [run.box[0], run.box[3]], [run.box[2], run.box[3]]].map(([x, y]) => point(x, y));
      const box = [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])),
        Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))];
      // Private-use dingbats have no portable Unicode equivalent. Keep
      // visible ones as artwork instead of substituting a missing glyph.
      if (hideExportedContent && /^[\p{Co}\s]+$/u.test(run.text)) {
        if (box[1] !== box[3]) symbols.add(run.object);
        return [];
      }
      // Keep hard line breaks as separate, editable Word paragraphs.
      const lines = cleanText(run.text).split(/\r\n|\r|\n/).filter(text => text.trim());
      // Coordinates go through PageToDevice, but font sizes and stroke weights
      // are lengths in the original PDF and need the same scale explicitly.
      return lines.map((text, index) => ({ ...run, text, size: run.size * pageScale,
        baseline: run.baseline && lines.length === 1 ? point(...run.baseline) : null,
        box: [box[0], box[1] + index * (box[3] - box[1]) / lines.length,
        box[2], box[1] + (index + 1) * (box[3] - box[1]) / lines.length] }));
    });
    const segments = [], objects = [], simplePaths = new Map(), paths = new Map();
    const visit = (object, parentMatrix, topLevel = false) => {
      const type = engine.FPDFPageObj_GetType(object);
      objects.push({ object, type, topLevel });
      if (type !== 2 && type !== 5) return;
      let matrix = [1, 0, 0, 1, 0, 0];
      if (engine.FPDFPageObj_GetMatrix(object, ptr)) matrix = [0, 4, 8, 12, 16, 20].map(offset => memory.getValue(ptr + offset, 'float'));
      matrix = multiply(parentMatrix, matrix);
      if (type === 5) {
        for (let index = 0; index < engine.FPDFFormObj_CountObjects(object); index++)
          visit(engine.FPDFFormObj_GetObject(object, index), matrix);
        return;
      }
      const transform = (x, y) => point(matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]);
      let previous = null, start = null, onlyRules = true;
      const pathSegments = [], commands = [], curve = [];
      const editable = topLevel && hideExportedContent && paths.size < 450 && engine.FPDFPath_CountSegments(object) <= 512;
      const add = (a, b) => {
        if (!a || !b) return;
        if (Math.abs(a[0] - b[0]) > .8 && Math.abs(a[1] - b[1]) > .8) { onlyRules = false; return; }
        const line = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
        if (Math.max(line[2] - line[0], line[3] - line[1]) > 5) { line.object = object; segments.push(line); pathSegments.push(line); }
      };
      for (let index = 0; index < engine.FPDFPath_CountSegments(object); index++) {
        const segment = engine.FPDFPath_GetPathSegment(object, index);
        if (!segment || !engine.FPDFPathSegment_GetPoint(segment, ptr + 32, ptr + 36)) continue;
        const next = transform(memory.getValue(ptr + 32, 'float'), memory.getValue(ptr + 36, 'float'));
        const kind = engine.FPDFPathSegment_GetType(segment);
        if (editable) {
          if (kind === 1) {
            curve.push(next);
            if (curve.length === 3) commands.push({ kind: 'cubicBezTo', points: curve.splice(0) });
          } else commands.push({ kind: kind === 2 ? 'moveTo' : 'lnTo', points: [next] });
          if (engine.FPDFPathSegment_GetClose(segment)) commands.push({ kind: 'close', points: [] });
        }
        if (kind === 2) start = next; // FPDF_SEGMENT_MOVETO
        else if (kind === 0) add(previous, next); // FPDF_SEGMENT_LINETO
        else onlyRules = false;
        previous = next;
        if (engine.FPDFPathSegment_GetClose(segment)) { add(previous, start); previous = start; }
      }
      if (onlyRules && pathSegments.length && engine.FPDFPath_GetDrawMode(object, ptr + 32, ptr + 36) &&
          memory.getValue(ptr + 32, 'i32') === 0 && memory.getValue(ptr + 36, 'i32')) simplePaths.set(object, pathSegments);
      if (editable && !curve.length) paths.set(object, vectorPath(engine, object, commands, Math.hypot(matrix[0], matrix[1]) * pageScale, ptr));
    };
    for (let index = 0; index < engine.FPDFPage_CountObjects(page); index++)
      visit(engine.FPDFPage_GetObject(page, index), [1, 0, 0, 1, 0, 0], true);
    const tables = detectTables(segments, runs);
    const hiddenRules = new Set();
    for (const table of tables) {
      const ruleObjects = new Set(table.segments.map(segment => segment.object));
      table.nativeBorders = [...ruleObjects].every(object =>
        simplePaths.has(object) && simplePaths.get(object).every(segment => table.segments.includes(segment)));
      const rules = [...ruleObjects].map(object => paths.get(object));
      if (rules[0]?.stroke && rules.every(rule => rule?.stroke?.rgb === rules[0].stroke.rgb && rule.weight === rules[0].weight))
        table.border = { color: rules[0].stroke.rgb, size: Math.min(96, Math.max(2, Math.round(rules[0].weight * 8))) };
      if (hideExportedContent && table.nativeBorders) for (const object of ruleObjects) {
        engine.FPDFPageObj_SetIsActive(object, false); hiddenRules.add(object);
      }
    }
    // Only hide text we can replace. Unmapped glyphs remain part of the artwork.
    const exportedText = new Set(runs.map(run => run.object));
    for (const { object, type, topLevel } of objects) {
      if (!hideExportedContent || type !== 1 || symbols.has(object)) continue;
      if (!exportedText.has(object) && topLevel && engine.FPDFPageObj_GetBounds(object, ptr, ptr + 4, ptr + 8, ptr + 12)) {
        // PDFium omits duplicate glyphs and layout spaces from its character
        // list. Don't leave a second, immovable copy under that Word text.
        const [l,b,r,t] = [0,4,8,12].map(offset => memory.getValue(ptr + offset, 'float'));
        const [x, y] = point((l+r)/2, (b+t)/2);
        if (r > l && t > b && !runs.some(({ box }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])) continue;
      }
      const group = readTextGroup(engine, object);
      for (const item of group ? textGroupObjects(engine, page, object) : [object])
        engine.FPDFPageObj_SetIsActive(item, false);
    }
    const graphics = [];
    if (hideExportedContent) for (const { object, topLevel } of objects) {
      if (!topLevel || hiddenRules.has(object)) continue;
      if (engine.FPDFPageObj_GetIsActive(object, ptr) && !memory.getValue(ptr, 'i32')) continue;
      let box = [0, 0, width, height];
      if (engine.FPDFPageObj_GetBounds(object, ptr, ptr+4, ptr+8, ptr+12)) {
        const [l,b,r,t] = [0,4,8,12].map(offset => memory.getValue(ptr+offset, 'float'));
        const a = point(l,b), z = point(r,t);
        box = [Math.min(a[0],z[0]), Math.min(a[1],z[1]), Math.max(a[0],z[0]), Math.max(a[1],z[1])];
      }
      graphics.push({ object, shape: paths.get(object), box, area: (box[2]-box[0])*(box[3]-box[1]) });
    }
    return { runs, tables, graphics, hasGraphics: objects.some(item => item.type !== 1 && item.type !== 5 && !hiddenRules.has(item.object)) };
  } finally {
    engine.FPDFText_ClosePage(textPage);
    memory.wasmExports.free(ptr);
  }
}


module.exports = { inspectPage };
