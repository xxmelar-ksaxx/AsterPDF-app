const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('aster', {
  setPresentation: enabled => ipcRenderer.invoke('pdf:presentation', enabled),
  onPresentationChanged: handler => {
    const listener = (_event, enabled) => handler(enabled);
    ipcRenderer.on('presentation:changed', listener);
    return () => ipcRenderer.removeListener('presentation:changed', listener);
  },
  getWorkspace: () => ipcRenderer.invoke('workspace:state'),
  copyEditObjects: payload => ipcRenderer.invoke('edit:copy', payload),
  copyText: text => ipcRenderer.invoke('edit:copy-text', text),
  readEditClipboard: () => ipcRenderer.invoke('edit:clipboard'),
  pasteNativeObjects: (bytes, fragment, pageIndex, dx, dy) => ipcRenderer.invoke('edit:paste-native', bytes, fragment, pageIndex, dx, dy),
  workspaceAction: (action, id, value) => ipcRenderer.send('workspace:action', action, id, value),
  onWorkspaceChanged: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on('workspace:changed', listener);
    return () => ipcRenderer.removeListener('workspace:changed', listener);
  },
  onWorkspaceDropHint: (handler) => {
    const listener = (_event, point) => handler(point);
    ipcRenderer.on('workspace:drop-hint', listener);
    return () => ipcRenderer.removeListener('workspace:drop-hint', listener);
  },
  onPrepareDocument: (handler) => {
    const listener = async (_event, request) => {
      let ok = false;
      try { ok = await handler(request.mode); } catch {}
      ipcRenderer.send('workspace:prepared', request.id, ok === true);
    };
    ipcRenderer.on('workspace:prepare', listener);
    return () => ipcRenderer.removeListener('workspace:prepare', listener);
  },
  openDialog: () => ipcRenderer.invoke('pdf:open-dialog'),
  addDialog: () => ipcRenderer.invoke('pdf:add-dialog'),
  openPath: (filePath) => ipcRenderer.invoke('pdf:open-path', filePath),
  openLink: (url) => ipcRenderer.invoke('pdf:open-link', url),
  closeDocument: (expectedPath) => ipcRenderer.invoke('pdf:close-document', expectedPath),
  onExternalOpen: (handler) => {
    const listener = (_event, request) => handler(request);
    ipcRenderer.on('pdf:external-open', listener);
    ipcRenderer.send('pdf:external-ready', true);
    return () => { ipcRenderer.send('pdf:external-ready', false); ipcRenderer.removeListener('pdf:external-open', listener); };
  },
  completeExternalOpen: (id) => ipcRenderer.send('pdf:external-complete', id),
  pathForFile: (file) => webUtils.getPathForFile(file),
  save: (bytes, saveAs, expectedPath) => ipcRenderer.invoke('pdf:save', bytes, saveAs, expectedPath),
  listOriginalText: (bytes, pageIndex) => ipcRenderer.invoke('pdf:list-original-text', bytes, pageIndex),
  listOriginalObjects: (bytes, pageIndex) => ipcRenderer.invoke('pdf:list-original-objects', bytes, pageIndex),
  previewOriginalGroup: (...args) => ipcRenderer.invoke('pdf:preview-original-object', ...args),
  previewOriginalObject: (bytes, pageIndex, index, width, height, rotation, transforms) => ipcRenderer.invoke('pdf:preview-original-object', bytes, pageIndex, index, width, height, rotation, transforms),
  applyOriginalTransforms: (bytes, transforms, target) => ipcRenderer.invoke('pdf:apply-original-transforms', bytes, transforms, target),
  editOriginalObject: (bytes, pageIndex, id, token, change) => ipcRenderer.invoke('pdf:edit-original-object', bytes, pageIndex, id, token, change),
  listInstalledFonts: () => ipcRenderer.invoke('fonts:list-installed'),
  readInstalledFont: (id, text) => ipcRenderer.invoke('fonts:read-installed', id, text),
replaceOriginalText: (bytes, pageIndex, objectIndex, expectedText, replacement, fontChoice, color) =>
ipcRenderer.invoke('pdf:replace-original-text', bytes, pageIndex, objectIndex, expectedText, replacement, fontChoice, color),
moveOriginalText: (bytes, pageIndex, objectIndex, expectedText, dx, dy) =>
  ipcRenderer.invoke('pdf:move-original-text', bytes, pageIndex, objectIndex, expectedText, dx, dy),
embedShapedText: (bytes, placements) => ipcRenderer.invoke('pdf:embed-shaped-text', bytes, placements),
  prepareCompressedSave: (expectedPath) => ipcRenderer.invoke('pdf:prepare-compressed-save', expectedPath),
  finishCompressedSave: (bytes, token, expectedPath, keepSource) => ipcRenderer.invoke('pdf:finish-compressed-save', bytes, token, expectedPath, keepSource),
  discardCompressedSave: (token) => ipcRenderer.invoke('pdf:discard-compressed-save', token),
  printDocx: () => ipcRenderer.invoke('docx:print'),
  listPrinters: () => ipcRenderer.invoke('pdf:printers'),
  printDocument: settings => ipcRenderer.invoke('pdf:print', settings),
  prepareWordExport: expectedPath => ipcRenderer.invoke('word:prepare-export', expectedPath),
  convertToWord: (bytes, token, expectedPath) => ipcRenderer.invoke('word:convert', bytes, token, expectedPath),
  discardWordExport: token => ipcRenderer.invoke('word:discard-export', token),
  prepareDataExport: expectedPath => ipcRenderer.invoke('data:prepare-export', expectedPath),
  convertToData: (bytes, token, expectedPath) => ipcRenderer.invoke('data:convert', bytes, token, expectedPath),
  discardDataExport: token => ipcRenderer.invoke('data:discard-export', token),
  onDataProgress: handler => {
    const listener = (_event, progress) => handler(progress);
    ipcRenderer.on('data:progress', listener);
    return () => ipcRenderer.removeListener('data:progress', listener);
  },
  onWordProgress: handler => {
    const listener = (_event, progress) => handler(progress);
    ipcRenderer.on('word:progress', listener);
    return () => ipcRenderer.removeListener('word:progress', listener);
  },
  getRecentPdfs: () => ipcRenderer.invoke('recent:list'),
  recentAction: (filePath, action) => ipcRenderer.invoke('recent:action', filePath, action),
  setRecentPreview: (filePath, preview) => ipcRenderer.invoke('recent:set-preview', filePath, preview),
  getLanguage: () => ipcRenderer.invoke('language:get'),
  setLanguage: preference => ipcRenderer.invoke('language:set', preference),
  onLanguageChanged: handler => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on('language:changed', listener);
    return () => ipcRenderer.removeListener('language:changed', listener);
  },
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getUpdateStatus: () => ipcRenderer.invoke('updates:status'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  downloadUpdate: () => ipcRenderer.invoke('updates:download'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  onUpdateStatus: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on('updates:changed', listener);
    return () => ipcRenderer.removeListener('updates:changed', listener);
  },
  setAuthorName: (name) => ipcRenderer.invoke('settings:set', name),
  setDirty: (value) => ipcRenderer.send('pdf:set-dirty', value),
  setSaving: (value) => ipcRenderer.send('pdf:set-saving', value),
  onDiscardRequest: (handler) => {
    const listener = (_event, id) => handler(id);
    ipcRenderer.on('pdf:confirm-discard', listener);
    return () => ipcRenderer.removeListener('pdf:confirm-discard', listener);
  },
  answerDiscardRequest: (id, discard) => ipcRenderer.send('pdf:confirm-discard-result', id, discard),
  onMenu: (channel, handler) => {
    if (!['menu:home', 'menu:update', 'menu:open', 'menu:save', 'menu:save-as', 'menu:print', 'menu:find', 'menu:settings', 'menu:about', 'menu:undo', 'menu:redo', 'menu:pdf-to-word', 'menu:pdf-to-data'].includes(channel)) return () => {};
    const listener = () => handler();
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
});
