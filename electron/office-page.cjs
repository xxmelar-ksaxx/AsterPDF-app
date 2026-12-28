const { inspectPage } = require('./pdf-page-content.cjs');
const { pageArtwork } = require('./word-artwork.cjs');
const { positionedLines, textFrames } = require('./word-positioning.cjs');

// Resolve characters before grouping. Both formats must use the same table
// boundaries, reading order, glyph corrections and page coordinate system.
async function officePage(engine, pdf, page, fonts, width, height, scale) {
  const { runs, tables, graphics } = inspectPage(engine, page, width, height, true, scale);
  await fonts.recoverArabic(engine, pdf, page, runs, scale);
  const inTables = new Set(tables.flatMap(table => table.runs));
  const lines = positionedLines(runs.filter(run => !inTables.has(run)));
  const cells = tables.flatMap(table => table.cells);
  for (const cell of cells) cell.lines = positionedLines(cell.runs, true);
  await fonts.prepare([...lines, ...cells.flatMap(cell => cell.lines)].flatMap(line => line.runs));
  const artwork = pageArtwork(engine, page, width, height, graphics);
  return { runs, tables, frames: textFrames(lines), artwork };
}

module.exports = { officePage };
