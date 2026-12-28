const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { init } = require('@embedpdf/pdfium');
const { createWordFonts } = require('./word-fonts.cjs');
const { officePage } = require('./office-page.cjs');
const { presentation } = require('./powerpoint-package.cjs');
const { slideContents } = require('./powerpoint-slide.cjs');

const progress = message => parentPort.postMessage({ progress: message });

async function convert() {
  progress('Loading the offline converter…');
  const wasmBinary = await fs.readFile(require.resolve('@embedpdf/pdfium/pdfium.wasm'));
  const engine = await init({ wasmBinary });
  engine.PDFiumExt_Init();
  const memory = engine.pdfium, input = workerData.bytes;
  let pdf = 0, pointer = 0;
  try {
    pointer = memory.wasmExports.malloc(input.length);
    if (!pointer) throw new Error('There is not enough memory to convert this PDF.');
    memory.HEAPU8.set(input, pointer);
    pdf = engine.FPDF_LoadMemDocument(pointer, input.length, '');
    if (!pdf) throw new Error('The PDF could not be opened for PowerPoint conversion.');
    const pages = engine.FPDF_GetPageCount(pdf);
    if (!pages) throw new Error('This PDF has no pages.');
    const fonts = createWordFonts(workerData.fontCatalog, { embed:false });
    let deck, slideWidth, slideHeight, tables = 0, mixed = false;
    const imageOnly = [], warnings = [];
    for (let i=0; i<pages; i++) {
      progress(`Converting slide ${i+1} of ${pages}…`);
      const page = engine.FPDF_LoadPage(pdf, i);
      if (!page) throw new Error(`Could not read page ${i+1}.`);
      try {
        const w = engine.FPDF_GetPageWidthF(page), h = engine.FPDF_GetPageHeightF(page);
        if (![w,h].every(n => Number.isFinite(n) && n>0)) throw new Error(`Invalid dimensions on page ${i+1}.`);
        // PowerPoint shares a single size across the deck. A 16:9 page
        // becomes 13 1/3 by 7 1/2 inches, regardless of source PDF units.
        if (!deck) {
          const factor = 960 / Math.max(w,h);
          slideWidth = Math.max(72, w*factor);
          slideHeight = Math.max(72, h*factor);
          deck = presentation(slideWidth, slideHeight);
        }
        const scale = Math.min(slideWidth/w, slideHeight/h);
        const width = w*scale, height = h*scale;
        const dx = (slideWidth-width)/2, dy = (slideHeight-height)/2;
        if (dx>.5 || dy>.5) mixed = true;
        const content = await officePage(engine, pdf, page, fonts, width, height, scale);
        tables += content.tables.length;
        if (!content.runs.length && content.artwork.length) imageOnly.push(i+1);
        if (content.runs.some(run=>run.text.includes('\ufffd')))
          warnings.push(`Page ${i+1} contains text with missing character mappings.`);
        deck.addSlide(picture => slideContents(content, dx, dy, picture));
      } finally { engine.FPDF_ClosePage(page); }
    }
    if (mixed) warnings.push('Pages with different proportions were centered to fit the slide size.');
    if (imageOnly.length) warnings.push(`Image-only slides: ${imageOnly.slice(0,20).join(', ')}${imageOnly.length>20?'…':''}. Scanned text requires OCR to edit.`);
    warnings.push(...fonts.warnings());
    progress('Creating PowerPoint slides…');
    const bytes = await deck.bytes();
    parentPort.postMessage({ bytes, pages, tables, warnings }, [bytes.buffer]);
  } finally {
    if (pdf) engine.FPDF_CloseDocument(pdf);
    if (pointer) memory.wasmExports.free(pointer);
    engine.FPDF_DestroyLibrary();
  }
}

convert().catch(error=>parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) }));
