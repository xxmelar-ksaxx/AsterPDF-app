const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { init } = require('@embedpdf/pdfium');
const { pageArtwork } = require('./word-artwork.cjs');
const {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell,
  WidthType, TableLayoutType, TableAnchorType, OverlapType, HeightRule, LineRuleType,
  AlignmentType, SectionType, BorderStyle, PageOrientation,
  HorizontalPositionRelativeFrom, VerticalPositionRelativeFrom, TextWrappingType
} = require('docx');
const { inspectPage } = require('./pdf-page-content.cjs');

const { createWordFonts, fitLine } = require('./word-fonts.cjs');
const { positionedLines, positionedShape, textFrames, rtl } = require('./word-positioning.cjs');

const twips = points => Math.round(points * 20);
const MAX_PAGE_POINTS = 22 * 72;
const progress = message => parentPort.postMessage({ progress: message });
function wordPicture(item, id) {
  return new ImageRun({
    type: 'png', data: item.data, transformation: { width: item.width * 96 / 72, height: item.height * 96 / 72 },
    floating: { horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: Math.round(item.x * 12700) },
      verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: Math.round(item.y * 12700) },
      behindDocument: item.behind, allowOverlap: true, lockAnchor: false, layoutInCell: false, zIndex: id,
      wrap: { type: TextWrappingType.NONE } },
    altText: { title: 'PDF artwork', description: 'Placed picture or complex graphics', name: 'PDF picture ' + id }
  });
}

function wordRuns(line, fontFamilies, fit = 1) {
  return line.runs.flatMap((run, index) => {
    const rawFont = run.font.replace(/^[A-Z]{6}\+/, '');
    const font = run.word?.family || fontFamilies[rawFont.toLowerCase()] || rawFont.replace(/[-,](bold|italic|regular|medium|light|semibold|bolditalic|boldoblique).*$/i, '') || 'Arial';
    const size = run.word?.size || Math.max(1, Math.min(800, Math.round(run.size * 2) / 2));
    const style = {
      font, size: size * 2, sizeComplexScript: size * 2,
      bold: run.word?.bold ?? (run.bold || /bold|black|semibold/i.test(rawFont)),
      boldComplexScript: run.word?.bold ?? (run.bold || /bold|black|semibold/i.test(rawFont)),
      italics: run.word?.italic ?? /italic|oblique/i.test(rawFont), italicsComplexScript: run.word?.italic ?? /italic|oblique/i.test(rawFont),
      scale: Math.max(1, Math.floor((run.word?.scale || 100) * fit)),
      color: run.color, rightToLeft: rtl(run.text) || (line.rtl && /^[()\s]+$/.test(run.text)), noProof: true, snapToGrid: false, kern: 0
    };
    const result = [];
    if (index && !/\s$/.test(line.runs[index - 1].text) && !/^\s/.test(run.text)) {
      const previous = line.runs[index - 1];
      const gap = line.rtl ? previous.box[0] - run.box[2] : run.box[0] - previous.box[2];
      if (gap > Math.min(run.size, previous.size) * .15) result.push(new TextRun({ ...style, text: ' ' }));
    }
    const text = line.rtl ? run.text.replace(/[\p{Nd}]+(?:[.,/٫٬:][\p{Nd}]+)*[+%٪]/gu, value => '\u200e' + value + '\u200e') : run.text;
    result.push(new TextRun({ ...style, text }));
    return result;
  });
}
function paragraph(line, fonts, options = {}, maxWidth = Infinity) {
  const { fit } = fitLine(line, maxWidth);
  return new Paragraph({
    children: wordRuns(line, fonts, fit), bidirectional: line.rtl, widowControl: false,
    alignment: line.rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
    spacing: { before: 0, after: 0, line: twips(Math.max(line.box[3] - line.box[1], ...line.runs.map(run => run.size)) * 1.08), lineRule: LineRuleType.AT_LEAST },
    ...options
  });
}
const ascent = line => Math.max(...line.runs.map(r => r.word?.ascent || r.size));
const leading = line => ascent(line) + Math.max(...line.runs.map(r => r.word?.descent || r.size * .3));

function wordFrame(frame, fonts, id) {
  const rtl = frame.lines[0].rtl;
  const edge = frame.edges.includes(rtl ? 2 : 0) ? (rtl ? 2 : 0) : frame.edges[0];
  const first = frame.lines[0];
  // Reserve extra room on the free side for Word's font substitution. Indents
  // keep the text anchored to the original ink edges even on short final lines.
  const padding = frame.size * .65;
  // Word places the baseline at about 80% of an exact line, even when
  // the font reserves unusually large ascenders and descenders (e.g. Cairo).
  const ratio = .8;
  const lineHeight = line => Math.min(leading(line), Math.max(...line.runs.map(r => r.size)) * 1.2);
  const gap = frame.lines[1]?.baseline - first.baseline;
  const firstHeight = gap > 0 ? Math.min(lineHeight(first), gap) : lineHeight(first);
  const x = frame.left - padding, y = first.baseline - firstHeight * ratio;
  const width = frame.right - frame.left + padding * 2;
  let cursor = y;
  const paragraphs = frame.lines.map((line, i) => {
    const left = line.runs.reduce((a,b) => a.box[0] < b.box[0] ? a : b);
    const right = line.runs.reduce((a,b) => a.box[2] > b.box[2] ? a : b);
    const inkLeft = line.box[0] - (left.word?.leftBearing || 0);
    const inkRight = line.box[2] + (right.word?.rightBearing || 0);
    const height = i ? Math.max(1, Math.min(lineHeight(line), (line.baseline - cursor) / ratio)) : firstHeight;
    const before = Math.max(0, line.baseline - cursor - height * ratio);
    cursor += before + height;
    const start = edge === 0 ? inkLeft - x : edge === 2 ? x + width - inkRight : 0;
    const physicalLeft = edge === 0 ? start : 0, physicalRight = edge === 2 ? start : 0;
    const alignLeft = edge === 0;
    return paragraph(line, fonts, {
      alignment: edge === 1 ? AlignmentType.CENTER : alignLeft ? AlignmentType.LEFT : AlignmentType.RIGHT,
      indent: { left: twips(rtl ? physicalRight : physicalLeft), right: twips(rtl ? physicalLeft : physicalRight) },
      spacing: { before: twips(before), after: 0, line: twips(height), lineRule: LineRuleType.EXACT }
    }, line.box[2] - line.box[0] + Math.max(1.5, frame.size * .25));
  });
  return positionedShape({ x, y, width, height: cursor - y + padding }, id, paragraphs);
}

function cellParagraphs(cell, fonts) {
  const { lines, box } = cell;
  if (!lines.length) return [new Paragraph({ spacing: { before: 0, after: 0, line: 1, lineRule: LineRuleType.EXACT } })];
  let cursor = box[1];
  return lines.map((line, index) => {
    const left = Math.max(0, line.box[0] - box[0] - (line.runs[0].word?.leftBearing || 0));
    const right = Math.max(0, box[2] - line.box[2] - (line.runs.at(-1).word?.rightBearing || 0));
    const centered = Math.abs(left - right) < 2;
    const alignRight = !centered && right < left;
    const indent = centered ? 0 : Math.min(left, right);
    const bottom = lines[index + 1]?.box[1] ?? box[3];
    const height = Math.max(1, Math.min(leading(line), bottom - cursor - 1));
    const before = Math.max(0, Math.min(bottom - cursor - height - 1, line.baseline - cursor - ascent(line)));
    cursor += before + height;
    return paragraph(line, fonts, {
      alignment: centered ? AlignmentType.CENTER : alignRight ? AlignmentType.RIGHT : AlignmentType.LEFT,
      indent: { left: twips(alignRight === line.rtl ? indent : 0), right: twips(alignRight === line.rtl ? 0 : indent) },
      spacing: { before: twips(before), after: 0, line: twips(height), lineRule: LineRuleType.EXACT }
    }, Math.max(1, box[2] - box[0] - indent - 1));
  });
}

function tableToWord(table, fonts) {
  const border = table.nativeBorders ? { style: BorderStyle.SINGLE, size: 6, color: '808080', ...table.border } : { style: BorderStyle.NONE, size: 0 };
  const rows = [];
  for (let row = 0; row < table.ys.length - 1; row++) {
    const cells = table.cells.filter(cell => cell.r0 === row).sort((a, b) => a.c0 - b.c0);
    rows.push(new TableRow({
      cantSplit: true, height: { value: twips(table.ys[row + 1] - table.ys[row]), rule: HeightRule.EXACT },
      children: cells.map(cell => {
        return new TableCell({
          columnSpan: cell.c1 - cell.c0, rowSpan: cell.r1 - cell.r0,
          width: { size: twips(cell.box[2] - cell.box[0]), type: WidthType.DXA },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          children: cellParagraphs(cell, fonts)
        });
      })
    }));
  }
  return new Table({
    rows, columnWidths: table.xs.slice(1).map((x, index) => twips(x - table.xs[index])),
    width: { size: twips(table.box[2] - table.box[0]), type: WidthType.DXA }, layout: TableLayoutType.FIXED,
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    float: { horizontalAnchor: TableAnchorType.PAGE, verticalAnchor: TableAnchorType.PAGE,
      absoluteHorizontalPosition: twips(table.box[0]), absoluteVerticalPosition: twips(table.box[1]), overlap: OverlapType.OVERLAP,
      topFromText: 0, bottomFromText: 0, leftFromText: 0, rightFromText: 0 }
  });
}

async function convert() {
  progress('Loading the offline converter…');
  const wasmBinary = await fs.readFile(require.resolve('@embedpdf/pdfium/pdfium.wasm'));
  const engine = await init({ wasmBinary }); engine.PDFiumExt_Init();
  const memory = engine.pdfium, pointer = memory.wasmExports.malloc(workerData.bytes.length);
  if (!pointer) throw new Error('There is not enough memory to convert this PDF.');
  let pdf = 0;
  try {
    memory.HEAPU8.set(workerData.bytes, pointer);
    pdf = engine.FPDF_LoadMemDocument(pointer, workerData.bytes.length, '');
    if (!pdf) throw new Error('The PDF could not be opened for Word conversion.');
    const count = engine.FPDF_GetPageCount(pdf), sections = [], imageOnlyPages = [], warnings = [];
    const fonts = createWordFonts(workerData.fontCatalog);
    let textCount = 0, tableCount = 0, drawingId = 100000, scaledPages = 0;
    for (let index = 0; index < count; index++) {
      progress(`Converting page ${index + 1} of ${count}…`);
      const page = engine.FPDF_LoadPage(pdf, index);
      if (!page) throw new Error(`Could not read page ${index + 1}.`);
      try {
        const sourceWidth = engine.FPDF_GetPageWidthF(page), sourceHeight = engine.FPDF_GetPageHeightF(page);
        if (![sourceWidth, sourceHeight].every(value => Number.isFinite(value) && value > 0))
          throw new Error(`Could not read the dimensions of page ${index + 1}.`);
        // Fit each Word section independently. PDFium maps the entire source
        // page to these dimensions for both object positions and bitmap crops.
        const scale = Math.min(1, MAX_PAGE_POINTS / Math.max(sourceWidth, sourceHeight));
        const width = sourceWidth * scale, height = sourceHeight * scale;
        if (scale < 1) scaledPages++;
        const { runs, tables, graphics } = inspectPage(engine, page, width, height, true, scale);
        await fonts.recoverArabic(engine, pdf, page, runs, scale);
        const inTables = new Set(tables.flatMap(table => table.runs));
        const lines = positionedLines(runs.filter(run => !inTables.has(run)));
        const cells = tables.flatMap(table => table.cells);
        for (const cell of cells) cell.lines = positionedLines(cell.runs, true);
        await fonts.prepare([...lines, ...cells.flatMap(cell => cell.lines)].flatMap(line => line.runs));
        textCount += runs.length; tableCount += tables.length;
        if (runs.some(run => run.text.includes('\ufffd'))) warnings.push(`Page ${index + 1} contains text with missing character mappings.`);
        const artwork = pageArtwork(engine, page, width, height, graphics);
        if (!runs.length && artwork.length) imageOnlyPages.push(index + 1);
        for (const item of artwork) item.behind = tables.length > 0;
        // One anchor paragraph per page prevents dense layouts spilling to a
        // new page. Pictures and vector shapes share a single stacking order.
        const anchor = new Paragraph({ bidirectional: false, spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
          children: [
            ...artwork.map(item => item.data ? wordPicture(item, drawingId++) : positionedShape(item, drawingId++)),
            ...textFrames(lines).map(frame => wordFrame(frame, workerData.fonts, drawingId++))
          ] });
        const blocks = tables.map(table => tableToWord(table, workerData.fonts));
        // docx swaps width/height for landscape, so supply portrait-ordered
        // dimensions plus orientation to retain the exact displayed PDF size.
        sections.push({ properties: { type: SectionType.NEXT_PAGE, page: { size: {
          width: twips(Math.min(width, height)), height: twips(Math.max(width, height)),
          orientation: width > height ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
          margin: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0, gutter: 0 } } },
          children: [anchor, ...blocks, new Paragraph({ spacing: { before: 0, after: 0, line: 1, lineRule: LineRuleType.EXACT } })] });
      } finally { engine.FPDF_ClosePage(page); }
    }
    if (!textCount && !imageOnlyPages.length) throw new Error('This PDF contains no visible content to export.');
    if (scaledPages) warnings.push(`Scaled ${scaledPages} oversized ${scaledPages === 1 ? 'page' : 'pages'} proportionally to fit Word’s 22-inch limit.`);
    warnings.push(...fonts.warnings());
    if (imageOnlyPages.length) warnings.push(`Artwork without extractable text on pages ${imageOnlyPages.slice(0, 20).join(', ')}${imageOnlyPages.length > 20 ? '…' : ''}. Scanned text requires OCR to edit.`);
    progress('Writing editable text and tables…');
    const doc = new Document({ creator: 'AsterPDF', title: workerData.title, description: 'Editable PDF conversion. Review layout and reconstructed tables before use.',
      fonts: fonts.embedded(), hyphenation: { autoHyphenation: false },
      styles: { default: { document: { run: { font: 'Arial', size: 22 }, paragraph: { spacing: { before: 0, after: 0 } } } } }, sections });
    const bytes = Uint8Array.from(await Packer.toBuffer(doc));
    parentPort.postMessage({ bytes, pages: count, tables: tableCount, warnings }, [bytes.buffer]);
  } finally {
    if (pdf) engine.FPDF_CloseDocument(pdf);
    memory.wasmExports.free(pointer);
    engine.FPDF_DestroyLibrary();
  }
}
convert().catch(cause => parentPort.postMessage({ error: cause instanceof Error ? cause.message : String(cause) }));
