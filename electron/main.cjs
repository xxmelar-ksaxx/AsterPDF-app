const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell, powerMonitor, clipboard, ClipboardItem } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRecentStore } = require('./recent.cjs');
const { listOriginalText, replaceOriginalText, moveOriginalText, embedShapedOverlays } = require('./original-text.cjs');
const { listOriginalObjects, editOriginalObject } = require('./original-objects.cjs');
const { previewOriginalObject } = require('./original-preview.cjs');
const { copyObjectsWorker: copyObjects, pasteObjectsWorker: pasteObjects } = require('./object-clipboard.cjs');
const { applyOriginalTransforms } = require('./original-transforms.cjs');
const { listInstalledFonts, getInstalledFont } = require('./installed-fonts.cjs');
const { createUpdateService, updateArchitecture } = require('./updates.cjs');
const { createUpdateInstaller } = require('./update-installer.cjs');
const { pdfPathsFromArguments, createFileOpenQueue } = require('./file-open.cjs');
const { createWorkspaces } = require('./workspaces.cjs');
const { createWordExport } = require('./word-export.cjs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'aster', privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);

let editClipboard = null, editClipboardToken = '';
const EDIT_CLIPBOARD_FORMAT = 'electron application/osclipboard;format="AsterPDF.Objects"';
let recentStore, updateService, updateInstaller, workspace, installProgress;
let installRequested = false;
const updateState = () => ({ ...updateService.getState(), transfer: updateInstaller.getState() });
const publishUpdate = () => { workspace?.refresh(); for (const tab of workspace?.documents || []) if (!tab.contents.isDestroyed()) tab.contents.send('updates:changed', updateState()); };
const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const SUPPORTED = new Set(['.pdf', '.docx', '.png', '.jpg', '.jpeg', '.webp']);
const pendingLaunchFiles = [];
function enqueueExternalPdf(filePath) {
  if (updateInstaller?.getState().phase === 'installing') return;
  if (!workspace) { pendingLaunchFiles.push(filePath); return; }
  void workspace.openFile(filePath).catch(() => {});
}
app.on('open-file', (event, filePath) => { event.preventDefault(); enqueueExternalPdf(filePath); });
const launchFiles = pdfPathsFromArguments(process.argv, { packaged: app.isPackaged, cwd: process.cwd() });
const primaryInstance = app.requestSingleInstanceLock({ pdfPaths: launchFiles });
if (!primaryInstance) app.quit();
else {
  pendingLaunchFiles.push(...launchFiles);
  app.on('second-instance', (_event, argv, cwd, data) => {
    const files = Array.isArray(data?.pdfPaths) ? data.pdfPaths : pdfPathsFromArguments(argv, { packaged: app.isPackaged, cwd });
    if (!files.length) { const owner = workspace?.currentOwner(); if (owner) { owner.window.restore(); owner.window.show(); owner.window.focus(); } }
    files.forEach(enqueueExternalPdf);
  });
}
function appOrigin(event) {
  if (!workspace?.ownerFor(event.sender) || event.senderFrame !== event.sender.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    return url.origin === 'aster://app' || (url.protocol === 'aster:' && url.hostname === 'app') ||
      Boolean(process.env.ASTERPDF_DEV_URL && url.origin === new URL(process.env.ASTERPDF_DEV_URL).origin);
  } catch { return false; }
}
function requireApp(event) {
  if (!appOrigin(event) || !workspace.documentFor(event.sender)) throw new Error('Untrusted document');
  if (updateInstaller?.getState().phase === 'installing') throw new Error('AsterPDF is restarting to install the update.');
}
const registeredHandlers = new Set(), registeredEvents = new Set();
function createDocumentController(tab) {
  let currentPath = null, dirty = false, saving = false, writing = false, preparedCompressedSave = null;
  let discardPrompt = null;
  const closePromptRunning = false;
  const wordExport = createWordExport({ dialog, getWindow: () => tab.owner.window, getCurrentPath: () => currentPath, sameFile, validatePdfBytes, listInstalledFonts });
  const dataExport = createWordExport({ dialog, getWindow: () => tab.owner.window, getCurrentPath: () => currentPath, sameFile, validatePdfBytes, listInstalledFonts, mode: 'data' });
  const fileOpenQueue = createFileOpenQueue({ send: request => tab.contents.send('pdf:external-open', request), extensions: [...SUPPORTED] });
  const handlers = new Map(), events = new Map();
  const documentIpc = {
    handle(channel, handler) {
      handlers.set(channel, handler);
      if (registeredHandlers.has(channel)) return;
      registeredHandlers.add(channel);
      ipcMain.handle(channel, (event, ...args) => {
        requireApp(event);
        const controller = workspace.documentFor(event.sender).controller;
        return controller.handlers.get(channel)(event, ...args);
      });
    },
    on(channel, handler) {
      events.set(channel, handler);
      if (registeredEvents.has(channel)) return;
      registeredEvents.add(channel);
      ipcMain.on(channel, (event, ...args) => {
        if (!appOrigin(event)) return;
        workspace.documentFor(event.sender)?.controller.events.get(channel)?.(event, ...args);
      });
    }
  };
function confirmDiscard() {
  if (saving || writing) {
    dialog.showMessageBoxSync(tab.owner.window, { type: 'info', message: uiText('AsterPDF is saving the PDF.'), detail: uiText('Please wait for the save to finish.') });
    return Promise.resolve(false);
  }
  if (!dirty) return Promise.resolve(true);
  if (!tab.owner.window || tab.owner.window.isDestroyed()) return Promise.resolve(false);
  if (discardPrompt) return discardPrompt.promise;
  const id = randomUUID();
  let resolvePrompt;
  const promise = new Promise((resolve) => { resolvePrompt = resolve; });
  discardPrompt = { id, promise, resolve: resolvePrompt };
  tab.contents.send('pdf:confirm-discard', id);
  return promise;
}

async function readFile(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (!SUPPORTED.has(extension)) throw new Error('Open a PDF, DOCX, PNG, JPEG, or WebP file.');
  const stats = await fs.stat(filePath);
  if (!stats.isFile() || stats.size > MAX_FILE_BYTES) throw new Error('This file is too large or is not a regular file.');
  const bytes = await fs.readFile(filePath);
  if (extension === '.pdf' && !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('This is not a PDF file.');
  if (extension === '.docx' && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error('This is not a DOCX file.');
  currentPath = filePath;
  dirty = false;
  if (extension === '.pdf') await recentStore.record(filePath, stats.mtimeMs).catch(() => {});
  return { name: path.basename(filePath), path: filePath, bytes: new Uint8Array(bytes), kind: extension.slice(1) };
}

async function selectFiles(append = false) {
  const result = await dialog.showOpenDialog(tab.owner.window, {
    title: uiText(append ? 'Add files to PDF' : 'Open a file'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF, Word and image files', extensions: ['pdf', 'docx', 'png', 'jpg', 'jpeg', 'webp'] }]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  if (append) {
    const files = [];
    for (const filePath of result.filePaths) {
      const stats = await fs.stat(filePath);
      if (!stats.isFile() || stats.size > MAX_FILE_BYTES) throw new Error('A selected file is too large.');
      const extension = path.extname(filePath).toLowerCase();
      if (!SUPPORTED.has(extension)) throw new Error('A selected file type is unsupported.');
      files.push({ path: filePath, name: path.basename(filePath), kind: extension.slice(1), bytes: new Uint8Array(await fs.readFile(filePath)) });
    }
    return files;
  }
  const opened = await workspace.openFile(result.filePaths[0], tab.owner, tab);
  for (const filePath of result.filePaths.slice(1)) await workspace.openFile(filePath, tab.owner);
  return opened;
}

async function writePdfBytes(rawBytes, target, keepSource = false) {
  if (writing) throw new Error('A PDF save is already in progress.');
  const bytes = validatePdfBytes(rawBytes);
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  writing = true;
  try {
    await workspace.writeFile(tab, target, async () => {
      await fs.writeFile(temporary, bytes);
      await fs.rename(temporary, target);
    });
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
    writing = false;
  }
  if (!keepSource) {
    currentPath = target;
    workspace.publish(tab.owner);
  }
  await fs.stat(target).then((stats) => recentStore.record(target, stats.mtimeMs)).catch(() => {});
  return { path: target, name: path.basename(target) };
}

async function savePdf(rawBytes, saveAs, expectedPath) {
  if (typeof expectedPath !== 'string' || currentPath !== expectedPath) throw new Error('The open PDF changed before saving.');
  validatePdfBytes(rawBytes);
  let target = currentPath;
  if (saveAs || !target || path.extname(target).toLowerCase() !== '.pdf') {
    const suggested = currentPath
      ? path.join(path.dirname(currentPath), `${path.parse(currentPath).name}${path.extname(currentPath).toLowerCase() === '.pdf' ? '-copy' : ''}.pdf`)
      : 'AsterPDF.pdf';
    const result = await dialog.showSaveDialog(tab.owner.window, {
      title: uiText('Save PDF'),
      defaultPath: suggested,
      filters: [{ name: 'PDF files', extensions: ['pdf'] }]
    });
    if (result.canceled || !result.filePath) return null;
    target = path.extname(result.filePath) ? result.filePath : `${result.filePath}.pdf`;
    if (path.extname(target).toLowerCase() !== '.pdf') throw new Error('Choose a .pdf filename.');
    if (currentPath && await sameFile(target, currentPath)) throw new Error('Save As needs a different filename to keep the original.');
  }
  return writePdfBytes(rawBytes, target);
}

async function prepareCompressedSave(expectedPath) {
  if (writing || preparedCompressedSave) throw new Error('A PDF save is already in progress.');
  if (typeof expectedPath !== 'string' || currentPath !== expectedPath) throw new Error('The open PDF changed before saving.');
  const suggested = currentPath
    ? path.join(path.dirname(currentPath), `${path.parse(currentPath).name}-compressed.pdf`)
    : 'AsterPDF-compressed.pdf';
  const result = await dialog.showSaveDialog(tab.owner.window, {
    title: uiText('Save compressed PDF'), defaultPath: suggested,
    filters: [{ name: 'PDF files', extensions: ['pdf'] }]
  });
  if (result.canceled || !result.filePath) return null;
  const target = path.extname(result.filePath) ? result.filePath : `${result.filePath}.pdf`;
  if (path.extname(target).toLowerCase() !== '.pdf') throw new Error('Choose a .pdf filename.');
  if (await sameFile(target, currentPath)) throw new Error('Choose a different filename to keep the original.');
  preparedCompressedSave = { token: randomUUID(), target, expectedPath };
  return { token: preparedCompressedSave.token, path: target };
}

async function finishCompressedSave(rawBytes, token, expectedPath, keepSource) {
  const prepared = preparedCompressedSave;
  if (!prepared || token !== prepared.token || expectedPath !== prepared.expectedPath || currentPath !== expectedPath) {
    throw new Error('The compressed save location is no longer valid.');
  }
  preparedCompressedSave = null;
  return writePdfBytes(rawBytes, prepared.target, keepSource === true);
}

  documentIpc.on('pdf:confirm-discard-result', (event, id, discard) => {
    if (!appOrigin(event) || !discardPrompt || discardPrompt.id !== id) return;
    const prompt = discardPrompt;
    discardPrompt = null;
    prompt.resolve(discard === true);
  });
  documentIpc.handle('pdf:open-dialog', (event) => { requireApp(event); return selectFiles(); });
  documentIpc.handle('pdf:presentation', (_event, enabled) => workspace.setPresentation(tab, enabled === true));
  documentIpc.handle('pdf:open-link', async (event, address) => {
    requireApp(event);
    if (typeof address !== 'string' || address.length > 4096 || /[\u0000-\u001f\u007f]/.test(address)) throw new Error('Invalid link.');
    const url = new URL(address);
    if (!['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported link type.');
    await shell.openExternal(url.href);
  });
  documentIpc.on('pdf:external-ready', (event, ready) => { if (appOrigin(event)) { tab.ready = ready === true; fileOpenQueue.setReady(ready === true); } });
  documentIpc.on('pdf:external-complete', (event, id) => { if (appOrigin(event)) fileOpenQueue.complete(id); });
  documentIpc.handle('pdf:add-dialog', (event) => { requireApp(event); return selectFiles(true); });
  documentIpc.handle('pdf:open-path', async (event, filePath) => {
    requireApp(event);
    if (typeof filePath !== 'string' || !SUPPORTED.has(path.extname(filePath).toLowerCase())) throw new Error('Select a PDF, DOCX, or image file.');
    return workspace.openFile(filePath, tab.owner, tab);
  });
  documentIpc.handle('pdf:save', (event, bytes, saveAs, expectedPath) => { requireApp(event); return savePdf(bytes, Boolean(saveAs), expectedPath); });
  documentIpc.handle('word:prepare-export', (event, expectedPath) => { requireApp(event); return wordExport.prepare(expectedPath); });
  documentIpc.handle('word:convert', (event, bytes, token, expectedPath) => {
    requireApp(event);
    return wordExport.convert(bytes, token, expectedPath, message => {
      if (!event.sender.isDestroyed()) event.sender.send('word:progress', { token, message });
    });
  });
  documentIpc.handle('word:discard-export', (event, token) => { requireApp(event); wordExport.discard(token); });
  documentIpc.handle('data:prepare-export', (event, expectedPath) => { requireApp(event); return dataExport.prepare(expectedPath); });
  documentIpc.handle('data:convert', (event, bytes, token, expectedPath) => {
    requireApp(event);
    return dataExport.convert(bytes, token, expectedPath, message => {
      if (!event.sender.isDestroyed()) event.sender.send('data:progress', { token, message });
    });
  });
  documentIpc.handle('data:discard-export', (event, token) => { requireApp(event); dataExport.discard(token); });
  documentIpc.handle('pdf:close-document', async (event, expectedPath) => {
    requireApp(event);
    if (typeof expectedPath !== 'string' || currentPath !== expectedPath) return false;
    if (!(await confirmDiscard()) || closePromptRunning || saving || writing || currentPath !== expectedPath) return false;
    currentPath = null;
    dirty = false;
    preparedCompressedSave = null;
    workspace.publish(tab.owner);
    return true;
  });
  documentIpc.handle('pdf:list-original-text', (event, bytes, pageIndex) => {
    requireApp(event); return listOriginalText(bytes, pageIndex);
  });
  documentIpc.handle('pdf:list-original-objects', (event, bytes, pageIndex) => {
    requireApp(event); return listOriginalObjects(bytes, pageIndex);
  });
  documentIpc.handle('pdf:preview-original-object', (event, ...args) => {
    requireApp(event); return previewOriginalObject(...args);
  });
  documentIpc.handle('pdf:apply-original-transforms', (event, bytes, transforms, target) => {
    requireApp(event); return applyOriginalTransforms(bytes, transforms, target);
  });
  documentIpc.handle('pdf:edit-original-object', (event, bytes, pageIndex, id, token, change) => {
    requireApp(event); return editOriginalObject(bytes, pageIndex, id, token, change);
  });
  documentIpc.handle('fonts:list-installed', async (event) => {
    requireApp(event);
    return (await listInstalledFonts()).map(({ id, family, style, postscriptName }) => ({ id, family, style, postscriptName }));
  });
  documentIpc.handle('fonts:read-installed', async (event, id, text) => {
    requireApp(event);
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || typeof text !== 'string' || text.length > 1000000)
      throw new Error('Invalid installed font request.');
    return (await getInstalledFont(id, text)).bytes;
  });
documentIpc.handle('pdf:replace-original-text', (event, bytes, pageIndex, objectIndex, expectedText, replacement, fontChoice, color) => {
  requireApp(event); return replaceOriginalText(bytes, pageIndex, objectIndex, expectedText, replacement, fontChoice, color);
  });
documentIpc.handle('pdf:move-original-text', (event, bytes, pageIndex, objectIndex, expectedText, dx, dy) => {
  requireApp(event); return moveOriginalText(bytes, pageIndex, objectIndex, expectedText, dx, dy);
});
documentIpc.handle('pdf:embed-shaped-text', async (event, bytes, placements) => {
  requireApp(event);
  const fallbackIndices = [];
  const result = await embedShapedOverlays(bytes, placements, fallbackIndices);
  return { bytes: result, fallbackIndices };
});
  documentIpc.handle('pdf:prepare-compressed-save', (event, expectedPath) => { requireApp(event); return prepareCompressedSave(expectedPath); });
  documentIpc.handle('pdf:finish-compressed-save', (event, bytes, token, expectedPath, keepSource) => {
    requireApp(event); return finishCompressedSave(bytes, token, expectedPath, keepSource);
  });
  documentIpc.handle('pdf:discard-compressed-save', (event, token) => {
    requireApp(event);
    if (preparedCompressedSave?.token === token) preparedCompressedSave = null;
  });
  documentIpc.handle('pdf:printers', async event => {
    requireApp(event);
    return (await tab.contents.getPrintersAsync()).map(({ name, displayName }) => ({ name, displayName }));
  });
  documentIpc.handle('pdf:print', async (event, settings) => {
    requireApp(event);
    const { deviceName, copies, landscape, color, pageSize, duplexMode } = settings;
    if (!Number.isInteger(copies) || copies < 1 || copies > 99 || typeof landscape !== 'boolean' ||
        typeof color !== 'boolean' || !['A3', 'A4', 'Letter', 'Legal'].includes(pageSize) ||
        !['simplex', 'shortEdge', 'longEdge'].includes(duplexMode)) throw new Error('Invalid print settings.');
    const printers = await tab.contents.getPrintersAsync();
    if (!printers.some(printer => printer.name === deviceName)) throw new Error('The selected printer is no longer available.');
    return new Promise((resolve, reject) => {
      tab.contents.print({ silent: true, printBackground: true, deviceName, copies, landscape, color, pageSize, duplexMode, collate: true }, (success, reason) => {
        if (success || /cancel/i.test(reason)) resolve();
        else reject(new Error(reason || 'The printer could not complete the job.'));
      });
    });
  });
  documentIpc.handle('docx:print', async (event) => {
    requireApp(event);
    const bytes = await tab.contents.printToPDF({
      printBackground: true, preferCSSPageSize: true, pageSize: 'A4',
      margins: { top: 0, right: 0, bottom: 0, left: 0 }
    });
    return new Uint8Array(bytes);
  });
  documentIpc.handle('recent:list', (event) => { requireApp(event); return recentStore.list(); });
  documentIpc.handle('recent:action', async (event, filePath, action) => {
    requireApp(event);
    const entry = (await recentStore.list()).find(item => item.path === filePath);
    if (!entry) throw new Error('This file is no longer in your recent documents.');
    if (action === 'pin' || action === 'unpin') await recentStore.pin(entry.path, action === 'pin');
    else if (action === 'remove') await recentStore.remove(entry.path);
    else if (action === 'reveal') shell.showItemInFolder(entry.path);
    else throw new Error('Unknown recent document action.');
    return recentStore.list();
  });
  documentIpc.handle('recent:set-preview', (event, filePath, preview) => {
    requireApp(event);
    if (typeof filePath !== 'string' || filePath !== currentPath) return;
    return recentStore.setPreview(filePath, preview);
  });
  documentIpc.handle('settings:get', (event) => { requireApp(event); return loadSettings(); });
  documentIpc.handle('settings:set', (event, name) => { requireApp(event); return storeSettings(name); });
  documentIpc.handle('edit:copy', async (_event, payload) => {
    if (!payload || !Array.isArray(payload.overlays) || !Array.isArray(payload.selections) || payload.selections.length > 2000) throw new Error('Invalid clipboard selection.');
    const token = randomUUID(); editClipboardToken = token;
    const text = payload.overlays.filter(o => o.kind === 'text').map(o => o.text || '').concat(payload.selections.filter(s => s.kind === 'native' && s.text).map(s => s.text)).join('\n');
    const pending = (async () => {
      await clipboard.write([new ClipboardItem({ 'text/plain': text, [EDIT_CLIPBOARD_FORMAT]: token })]);
      return { overlays: payload.overlays, videos: payload.videos || [],
        fragment: payload.selections.some(s => s.kind === 'native') ? await copyObjects(validatePdfBytes(payload.bytes), payload.selections.filter(s => s.kind === 'native'), payload.transforms) : undefined };
    })();
    editClipboard = pending;
    try { await pending; } catch (error) { if (editClipboard === pending) editClipboard = null; throw error; }
  });
  documentIpc.handle('edit:copy-text', (event, text) => {
    requireApp(event);
    if (typeof text !== 'string' || text.length > 10000000) throw new Error('Invalid clipboard text.');
    return clipboard.writeText(text);
  });
  documentIpc.handle('edit:clipboard', async () => {
    const token = editClipboardToken;
    const objects = await editClipboard;
    const items = await clipboard.read();
    for (const item of items) if (objects && item.types.includes(EDIT_CLIPBOARD_FORMAT) && await (await item.getType(EDIT_CLIPBOARD_FORMAT)).text() === token) return { objects };
    for (const item of items) {
      const type = item.types.find(type => ['image/png','image/jpeg','image/webp'].includes(type));
      if (type) return {image:`data:${type};base64,${Buffer.from(await (await item.getType(type)).arrayBuffer()).toString('base64')}`};
    }
    return { text: await clipboard.readText() };
  });
  documentIpc.handle('edit:paste-native', (_event, bytes, fragment, pageIndex, dx, dy) => pasteObjects(validatePdfBytes(bytes), validatePdfBytes(fragment), pageIndex, dx, dy));

  documentIpc.handle('updates:status', (event) => { requireApp(event); return updateState(); });
  documentIpc.handle('updates:check', async (event) => { requireApp(event); await updateService.check(true); return updateState(); });
  documentIpc.handle('updates:download', async (event) => {
    requireApp(event);
    const state = updateService.getState();
    if (!state.available) throw new Error('Check for updates first.');
    await updateInstaller.download(updateService.getDownloadTarget());
    return updateState();
  });
  documentIpc.handle('updates:install', async (event) => {
    requireApp(event);
    // The renderer awaits a successful PDF save first. Refuse to exit if any
    // document work is still outstanding, even if this IPC is called directly.
    if (dirty || saving || writing || preparedCompressedSave || discardPrompt || closePromptRunning)
      throw new Error('Save your changes and wait for the save to finish before installing.');
    if (installRequested || updateInstaller.getState().phase !== 'ready') throw new Error('The update is not ready to install.');
    installRequested = true;
    try {
      await workspace.saveAll();
      const version = updateInstaller.getState().version;
      const indicator = await installProgress.show(uiText('Installing AsterPDF {0}…').replace('{0}', version),
        uiText('Waiting for AsterPDF to reopen…'), languageState().language === 'ar').catch(() => false);
      if (workspace.documents.some(doc => doc.controller.dirty || doc.controller.saving || doc.controller.writing)) {
        throw new Error('Save your changes and wait for the save to finish before installing.');
      }
      updateInstaller.install(indicator);
    } catch (error) {
      await installProgress.clear().catch(() => {});
      throw error;
    } finally { installRequested = false; }
  });
  documentIpc.on('pdf:set-dirty', (event, value) => { if (appOrigin(event)) { dirty = value === true; workspace.publish(tab.owner); } });
  documentIpc.on('pdf:set-saving', (event, value) => { if (appOrigin(event)) { saving = value === true; workspace.publish(tab.owner); } });
  return { handlers, events, queue: fileOpenQueue, readFile, confirmDiscard,
    get currentPath() { return currentPath; }, get dirty() { return dirty; }, get saving() { return saving; }, get writing() { return writing; },
    dispose() { fileOpenQueue.reset(); discardPrompt?.resolve(false); wordExport.dispose(); dataExport.dispose(); }
  };
}
async function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

async function loadSettings() {
  try {
    const value = JSON.parse(await fs.readFile(await settingsFile(), 'utf8'));
    return { authorName: typeof value.authorName === 'string' ? value.authorName.slice(0, 80) : '' };
  } catch {
    return { authorName: '' };
  }
}

async function storeSettings(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    throw new Error('Enter a name of 1 to 80 characters.');
  }
  const authorName = name.trim();
  const file = await settingsFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ authorName }, null, 2), { mode: 0o600 });
  return { authorName };
}

function validatePdfBytes(rawBytes) {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength < 8 || rawBytes.byteLength > MAX_FILE_BYTES) {
    throw new Error('Invalid PDF data.');
  }
  const bytes = Buffer.from(rawBytes);
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('Invalid PDF data.');
  return bytes;
}

async function sameFile(first, second) {
  const resolvedFirst = path.resolve(first);
  const resolvedSecond = path.resolve(second);
  if ((process.platform === 'win32' ? resolvedFirst.toLowerCase() : resolvedFirst) ===
      (process.platform === 'win32' ? resolvedSecond.toLowerCase() : resolvedSecond)) return true;
  try {
    const [firstStat, secondStat] = await Promise.all([fs.stat(first), fs.stat(second)]);
    return firstStat.dev === secondStat.dev && firstStat.ino === secondStat.ino;
  } catch { return false; }
}

const arabic = require('./ar.json');
function uiText(key) { return languageState().language === 'ar' ? arabic[key] || key : key; }
const { resolveLanguage, menuLanguage } = require('./language.cjs');
let languagePreference = 'system';
let installMenu;
function languageState() {
  return { preference: languagePreference, language: resolveLanguage(languagePreference, app.getPreferredSystemLanguages()) };
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  const languageFile = path.join(app.getPath('userData'), 'language.json');
  try {
    const saved = JSON.parse(await fs.readFile(languageFile, 'utf8'));
    if (['ar', 'en'].includes(saved)) languagePreference = saved;
  } catch { /* First launch uses the system preference. */ }
  ipcMain.handle('language:get', event => { if (!appOrigin(event)) throw new Error('Untrusted window'); return languageState(); });
  let pendingLanguage = Promise.resolve();
  ipcMain.handle('language:set', (event, preference) => {
    requireApp(event);
    if (!['ar', 'en', 'system'].includes(preference)) throw new Error('Unknown language.');
    const save = pendingLanguage.then(async () => {
      await fs.mkdir(path.dirname(languageFile), { recursive: true });
      await fs.writeFile(languageFile + '.tmp', JSON.stringify(preference), { mode: 0o600 });
      await fs.rename(languageFile + '.tmp', languageFile);
      languagePreference = preference;
      installMenu();
      const state = languageState();
      for (const contents of [...BrowserWindow.getAllWindows().map(w => w.webContents), ...workspace.documents.map(tab => tab.contents)]) {
        if (!contents.isDestroyed()) contents.send('language:changed', state);
      }
      return state;
    });
    pendingLanguage = save.catch(() => {});
    return save;
  });
  recentStore = createRecentStore(app.getPath('userData'));
  installProgress = require('./install-progress.cjs').createInstallProgress(app.getPath('userData'));
  updateInstaller = createUpdateInstaller({ updater: require('electron-updater').autoUpdater,
    isPackaged: app.isPackaged, onChange: () => {
      if (updateInstaller?.getState().phase === 'error') void installProgress.clear().catch(() => {});
      publishUpdate();
    } });
  updateService = createUpdateService({ userDataPath: app.getPath('userData'), currentVersion: app.getVersion(),
    arch: updateArchitecture(process.platform, process.arch, app.runningUnderARM64Translation),
    openExternal: (url) => shell.openExternal(url),
    onChange: publishUpdate });
  const dist = path.join(__dirname, '..', 'dist');
  protocol.handle('aster', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'app') return new Response('Not found', { status: 404 });
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const resolved = path.resolve(dist, relative || 'index.html');
      if (!resolved.startsWith(dist + path.sep)) return new Response('Not found', { status: 404 });
      const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(resolved)] || 'application/octet-stream';
      return new Response(new Uint8Array(await fs.readFile(resolved)), { headers: { 'content-type': mime } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed = details.url.startsWith('aster://app/') ||
      (process.env.ASTERPDF_DEV_URL && details.url.startsWith(new URL(process.env.ASTERPDF_DEV_URL).origin + '/')) ||
      details.url.startsWith('blob:') || details.url.startsWith('data:');
    callback({ cancel: !allowed });
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  workspace = createWorkspaces({ createController: createDocumentController, trusted: appOrigin, sameFile,
    getUpdateStatus: updateState, installing: () => updateInstaller?.getState().phase === 'installing' });
  workspace.register(ipcMain);
  const send = channel => workspace.sendMenu(channel);
  installMenu = () => Menu.setApplicationMenu(Menu.buildFromTemplate(menuLanguage([
    {
      label: 'File', submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => workspace.newDocumentTab() },
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => workspace.newDocumentWindow() },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => workspace.closeActive() },
        { type: 'separator' },
        { label: 'Open File…', accelerator: 'CmdOrCtrl+O', click: () => send('menu:open') },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('menu:save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('menu:save-as') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => send('menu:print') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { label: 'Edit', submenu: [
      { label: 'Find in document', accelerator: 'CmdOrCtrl+F', click: () => send('menu:find') },
      { type: 'separator' },
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('menu:undo') },
      { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: () => send('menu:redo') },
      { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
    ] },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    { label: 'Tools', submenu: [
      { label: 'PDF to Word', click: () => send('menu:pdf-to-word') },
      { label: 'PDF to Data', click: () => send('menu:pdf-to-data') }
    ] },
    { label: 'Settings', submenu: [{ label: 'Settings…', click: () => send('menu:settings') }] },
    { label: 'About', ...(process.platform === 'darwin'
      ? { submenu: [{ label: 'About AsterPDF', click: () => send('menu:about') }] }
      : { click: () => send('menu:about') }) }
  ], languageState().language)));
  installMenu();
  workspace.createWindow().window.once('ready-to-show', () => { void installProgress.clear().catch(() => {}); });
  for (const filePath of pendingLaunchFiles.splice(0)) enqueueExternalPdf(filePath);
  void updateService.start();
  powerMonitor.on('resume', () => { void updateService.check(false); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) workspace.createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  if (!workspace || workspace.quitting || !workspace.documents.length || updateInstaller?.getState().phase === 'installing') return;
  event.preventDefault();
  void workspace.quit().then(approved => { if (approved) app.quit(); }).catch(error => console.error('Could not close workspace:', error));
});
app.on('will-quit', () => { updateService?.stop(); });
