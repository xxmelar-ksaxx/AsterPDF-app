export {};

declare global {
  type LanguageState = { preference: 'system' | 'ar' | 'en'; language: 'ar' | 'en' };
  type PrinterSettings = { deviceName: string; copies: number; landscape: boolean; color: boolean; pageSize: 'A4' | 'Letter' | 'Legal' | 'A3'; duplexMode: 'simplex' | 'longEdge' | 'shortEdge' };
  type PrintSelection = { settings: PrinterSettings; indices: number[] };
  type WorkspaceState = {
    update?: UpdateStatus | null;
    activeId: string | null; dragging: boolean;
    tabs: { id: string; name: string; path: string; dirty: boolean; busy: boolean; crashed: boolean }[];
  };
  interface Window {
    aster: {
      getWorkspace(): Promise<WorkspaceState>;
      copyEditObjects(payload: ObjectClipboard & { bytes?: Uint8Array; selections: EditSelection[]; transforms: OriginalTransform[] }): Promise<void>;
      copyText(text: string): Promise<void>;
      readEditClipboard(): Promise<{ objects?: ObjectClipboard; text?: string; image?: string }>;
      pasteNativeObjects(bytes: Uint8Array, fragment: Uint8Array, pageIndex: number, dx: number, dy: number): Promise<{ bytes: Uint8Array; indices: number[] }>;
      workspaceAction(action: 'home' | 'update' | 'new-tab' | 'new-window' | 'select' | 'close' | 'detach' | 'drag-start' | 'drag-move' | 'drag-end' | 'drop-index', id?: string, value?: number | boolean): void;
      onWorkspaceChanged(handler: (state: WorkspaceState) => void): () => void;
      onWorkspaceDropHint(handler: (point: { x: number; y: number } | null) => void): () => void;
      onPrepareDocument(handler: (mode: 'close' | 'save') => Promise<boolean>): () => void;
      setPresentation(enabled: boolean): Promise<boolean>;
      onPresentationChanged(handler: (enabled: boolean) => void): () => void;
      openDialog(): Promise<OpenedFile | null>;
      addDialog(): Promise<OpenedFile[] | null>;
      openPath(path: string): Promise<OpenedFile | null>;
      openLink(url: string): Promise<void>;
      closeDocument(expectedPath: string): Promise<boolean>;
      onExternalOpen(handler: (request: { id: string; path: string }) => void): () => void;
      completeExternalOpen(id: string): void;
      pathForFile(file: File): string;
      save(bytes: Uint8Array, saveAs: boolean, expectedPath: string): Promise<{ path: string; name: string } | null>;
      listOriginalText(bytes: Uint8Array, pageIndex: number): Promise<OriginalPdfText[]>;
      listOriginalObjects(bytes: Uint8Array, pageIndex: number): Promise<OriginalPdfObject[]>;
      previewOriginalGroup(bytes: Uint8Array, pageIndex: number, indices: number[], width: number, height: number, rotation: number, transforms: OriginalTransform[]): Promise<{png:Uint8Array;moving:boolean}[]>;
      previewOriginalObject(bytes: Uint8Array, pageIndex: number, index: number, width: number, height: number, rotation: number, transforms?: OriginalTransform[]): Promise<Uint8Array[]>;
      applyOriginalTransforms(bytes: Uint8Array, transforms: OriginalTransform[]): Promise<Uint8Array>;
      applyOriginalTransforms(bytes: Uint8Array, transforms: OriginalTransform[], target: {pageIndex:number;index:number}): Promise<{bytes:Uint8Array;index:number}>;
      editOriginalObject(bytes: Uint8Array, pageIndex: number, id: string, token: string, change: OriginalObjectChange): Promise<Uint8Array>;
      listInstalledFonts(): Promise<{ id: string; family: string; style: string; postscriptName: string }[]>;
      readInstalledFont(id: string, text: string): Promise<Uint8Array>;
      replaceOriginalText(bytes: Uint8Array, pageIndex: number, objectIndex: number, expectedText: string, replacement: string, fontChoice?: string, color?: number[]): Promise<Uint8Array>;
      moveOriginalText(bytes: Uint8Array, pageIndex: number, objectIndex: number, expectedText: string, dx: number, dy: number): Promise<Uint8Array>;
      embedShapedText(bytes: Uint8Array, placements: { pageIndex: number; text: string; size: number; matrix: number[]; color: number[]; fontChoice?: string; bold?: boolean; opacity?: number }[]): Promise<{ bytes: Uint8Array; fallbackIndices: number[] }>;
      prepareCompressedSave(expectedPath: string): Promise<{ token: string; path: string } | null>;
      finishCompressedSave(bytes: Uint8Array, token: string, expectedPath: string, keepSource?: boolean): Promise<{ path: string; name: string }>;
      discardCompressedSave(token: string): Promise<void>;
      printDocx(): Promise<Uint8Array>;
      listPrinters(): Promise<{ name: string; displayName: string }[]>;
      printDocument(settings: PrinterSettings): Promise<void>;
      prepareWordExport(expectedPath: string): Promise<{ token: string; path: string } | null>;
      convertToWord(bytes: Uint8Array, token: string, expectedPath: string): Promise<WordExportResult>;
      discardWordExport(token: string): Promise<void>;
      prepareDataExport(expectedPath: string): Promise<{ token: string; path: string } | null>;
      convertToData(bytes: Uint8Array, token: string, expectedPath: string): Promise<WordExportResult>;
      discardDataExport(token: string): Promise<void>;
      onDataProgress(handler: (progress: { token: string; message: string }) => void): () => void;
      onWordProgress(handler: (progress: { token: string; message: string }) => void): () => void;
      getRecentPdfs(): Promise<RecentPdf[]>;
      recentAction(filePath: string, action: 'pin' | 'unpin' | 'remove' | 'reveal'): Promise<RecentPdf[]>;
      setRecentPreview(path: string, preview: string): Promise<void>;
      getLanguage(): Promise<LanguageState>;
      setLanguage(preference: LanguageState['preference']): Promise<LanguageState>;
      onLanguageChanged(handler: (state: LanguageState) => void): () => void;
      getSettings(): Promise<{ authorName: string }>;
      getUpdateStatus(): Promise<UpdateStatus>;
      checkForUpdates(): Promise<UpdateStatus>;
      downloadUpdate(): Promise<UpdateStatus>;
      installUpdate(): Promise<void>;
      onUpdateStatus(handler: (state: UpdateStatus) => void): () => void;
      setAuthorName(name: string): Promise<{ authorName: string }>;
      setDirty(value: boolean): void;
      setSaving(value: boolean): void;
      onDiscardRequest(handler: (id: string) => void): () => void;
      answerDiscardRequest(id: string, discard: boolean): void;
      onMenu(channel: 'menu:home' | 'menu:update' | 'menu:open' | 'menu:save' | 'menu:save-as' | 'menu:print' | 'menu:find' | 'menu:settings' | 'menu:about' | 'menu:undo' | 'menu:redo' | 'menu:pdf-to-word' | 'menu:pdf-to-data', handler: () => void): () => void;
    };
  }
}

export interface OpenedPdf {
  name: string;
  path: string;
  bytes: Uint8Array;
  needsSave?: boolean;
}

export interface WordExportResult { path: string; name: string; pages: number; tables: number; warnings: string[] }

export interface UpdateStatus {
  transfer: {
    phase: 'idle' | 'preparing' | 'downloading' | 'ready' | 'installing' | 'error';
    version: string | null;
    percent: number;
    transferred: number;
    total: number;
    error: string | null;
  };
  status: 'idle' | 'checking' | 'current' | 'available' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  available: boolean;
  downloadAvailable: boolean;
  lastCheckedAt: number | null;
  error: string | null;
}

export interface OriginalPdfText {
  spans?: ([number, number] | null)[];
  index: number;
  text: string;
  box: number[];
  fontName: string;
  matrix: number[];
  fontSize: number;
  color: number[];
}

export interface OriginalPdfObject {
  id: string;
  token: string;
  kind: 'image' | 'shape' | 'bullet' | 'group';
  box: number[];
  fill: number[] | null;
  stroke: number[] | null;
  strokeWidth: number;
  shape?: string;
}
export type OriginalObjectChange = { type: 'transform'; matrix: number[] } | { type: 'delete' } |
  { type: 'color'; channel: 'fill' | 'stroke'; color: number[] } | { type: 'replace-image'; png: Uint8Array };
export type OriginalObjectSelection = { pageId: string; pageIndex: number; object: OriginalPdfObject };

export interface OpenedFile extends OpenedPdf {
  kind: 'pdf' | 'docx' | 'png' | 'jpg' | 'jpeg' | 'webp';
}

export interface RecentPdf {
  pinned?: boolean;
  path: string;
  name: string;
  openedAt: number;
  preview: string | null;
}

export type OriginalTransform = { pageIndex: number; index: number; matrix: number[]; text?: string; deleted?: boolean; fill?: number[]; stroke?: number[] };

export type EditSelection = { frameId?: string } & ({ kind: 'overlay'; id: string; pageId: string } | { kind: 'native'; pageId: string; pageIndex: number; index: number; box: number[]; text?: string });
export type ObjectClipboard = { overlays: import('./pdf/overlays').OverlayObject[]; fragment?: Uint8Array; videos: { id: string; bytes: Uint8Array }[] };
