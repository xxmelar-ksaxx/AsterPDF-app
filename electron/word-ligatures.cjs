// Some subset fonts map a two-letter final glyph to only its last
// character. Compare the actual PDF ink against ligatures shaped by the
// original typeface. Never infer letters from a word list or glyph IDs.
const joining = 'ئبتثجحخسشصضطظعغفقكلمنهي';
const resolution = 112; // pixels per em, independent of page or export scale
const pad = 3; // include background around distinguishing dots
const forms = new WeakMap();

function candidates(face, last) {
  if (!forms.has(face)) forms.set(face, new Map());
  const cache = forms.get(face);
  if (cache.has(last)) return cache.get(last);
  const list = [];
  for (const prefix of ['', ...joining]) {
    const text = prefix + last;
    const { glyphs } = face.layout('ـ' + text);
    if (glyphs.length !== 2 || !glyphs[0].id || glyphs[1].id !== face.glyphForCodePoint(0x640).id) continue;
    const glyph = glyphs[0], box = glyph.bbox, unit = resolution / face.unitsPerEm;
    list.push({ text, glyph, unit, width: (box.maxX - box.minX) * unit,
      top: box.maxY * unit, bottom: box.minY * unit });
  }
  cache.set(last, list);
  return list;
}

function reference(form) {
  if (form.image) return form.image;
  const { createCanvas, Path2D } = require('@napi-rs/canvas');
  const width = Math.ceil(form.width), height = Math.ceil(form.top - form.bottom) + pad * 2;
  const ctx = createCanvas(width, height).getContext('2d');
  ctx.setTransform(form.unit, 0, 0, -form.unit, -form.glyph.bbox.minX * form.unit, form.top + pad);
  ctx.fill(new Path2D(form.glyph.path.toSVG()));
  return form.image = ctx.getImageData(0, 0, width, height);
}

// PDFium rounds object and character bounds separately. Allow a small
// translation, keeping the scale and all dot positions intact.
function similarity(source, target) {
  let best = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    let total = 0, common = 0;
    for (let y = 0; y < target.height; y++) {
      let sum = 0, overlap = 0;
      const row = source.y + dy + y;
      for (let x = 0; x < target.width; x++) {
        const col = source.x + dx + x;
        const a = row >= 0 && row < source.height && col >= 0 && col < source.width
          ? source.data[row * source.stride + col * 4 + 3] : 0;
        const b = target.data[(y * target.width + x) * 4 + 3];
        sum += a + b;
        overlap += Math.min(a, b);
      }
      // Give rows of dots enough influence to distinguish e.g. تى and نى
      // even though most of their ink is the same horizontal stroke.
      const weight = 1 / Math.max(12 * 255, sum);
      total += weight * sum;
      common += weight * overlap;
    }
    if (total) best = Math.max(best, 2 * common / total);
  }
  return best;
}

function recoverFinals(engine, pdf, page, run, face, pageScale) {
  if (!run.wordGlyphs?.length || !face.hasGlyphForCodePoint(0x640)) return;
  const letters = Array.from(run.text.trim());
  const scale = resolution * pageScale / run.size;
  const memory = engine.pdfium;
  let bitmap = 0, source, changed = false;
  try {
    for (const {index, bounds, baseline} of run.wordGlyphs) {
      if (!index || !(joining + 'ـ').includes(letters[index - 1])) continue;
      const [left,bottom,right,top] = bounds;
      const width = (right-left) * scale;
      if (width < 18 || width > 240) continue;
      const possible = candidates(face, letters[index]).filter(form =>
        Math.abs(form.width-width) < 3 && Math.abs(form.top-(top-baseline)*scale) < 3 &&
        Math.abs(form.bottom-(bottom-baseline)*scale) < 3);
      if (!possible.length || possible.some(form => form.text.length === 1)) continue;
      if (!bitmap) {
        const ptr = memory.wasmExports.malloc(16);
        let box;
        try {
          if (!engine.FPDFPageObj_GetBounds(run.object, ptr, ptr+4, ptr+8, ptr+12)) return;
          box = [0,4,8,12].map(n => memory.getValue(ptr+n, 'float') * scale);
        } finally { memory.wasmExports.free(ptr); }
        if (!box.every(Number.isFinite) || box[2]-box[0] > 16384 || box[3]-box[1] > 512) return;
        bitmap = engine.FPDFTextObj_GetRenderedBitmap(pdf, page, run.object, scale);
        if (!bitmap || engine.FPDFBitmap_GetFormat(bitmap) !== 4) return;
        const stride = engine.FPDFBitmap_GetStride(bitmap), height = engine.FPDFBitmap_GetHeight(bitmap);
        const address = engine.FPDFBitmap_GetBuffer(bitmap);
        source = { stride, height, width: engine.FPDFBitmap_GetWidth(bitmap),
          data: memory.HEAPU8.subarray(address, address + stride * height),
          left: Math.floor(box[0]), top: Math.ceil(box[3]) };
      }
      source.x = Math.round(left * scale) - source.left;
      source.y = source.top - Math.round(top * scale) - pad;
      const matches = possible.map(form => ({ text: form.text, score: similarity(source, reference(form)) }))
        .sort((a,b) => b.score - a.score);
      if (matches[0].score < .9 || matches[0].score - (matches[1]?.score || 0) < .015) continue;
      letters[index] = matches[0].text;
      changed = true;
    }
    if (changed) {
      run.text = run.text.replace(run.text.trim(), () => letters.join(''));
      if (run.spans) run.spans = run.spans.flatMap((span,i) => Array(letters[i].length).fill(span));
    }
  } finally { if (bitmap) engine.FPDFBitmap_Destroy(bitmap); }
}

module.exports = { recoverFinals };
