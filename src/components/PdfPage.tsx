import { useTextRange } from './useTextRange';
import { t } from '../i18n';
import { joinParagraphFrames } from './join-paragraph-frames';
import { detectParagraphs, type Paragraph } from '../pdf/paragraphs';
import useMarqueeSelection, { type SelectionCandidate } from './useMarqueeSelection';
import { isDrawingObject } from '../pdf/overlays';
import { textOverlaySize } from './text-overlay-size';
import useEditSelectionDrag from './useEditSelectionDrag';
import type { EditSelection } from '../types';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { MessageSquare } from 'lucide-react';
import { onFinishInlineEdit } from '../finish-inline-edit';
import { AnnotationType, OPS, type PDFDocumentProxy, type PageViewport } from 'pdfjs-dist';
import { markupKind, readPageComments, type PdfComment } from '../pdf/comments';
import type { PlacedSignature, SavedSignature } from '../signatures/library';
import OverlayLayer, { type OverlayTool, type PendingImage } from './OverlayLayer';
import type { OverlayObject, TextAppearance } from '../pdf/overlays';
import TextFrame from './TextFrame';
import CommentPin from './CommentPin';
import CommentMarkup, { markupAtPoint } from './CommentMarkup';
import PdfTextSelection, { registerSelectionPage, selectedPdfText } from './PdfTextSelection';
import SearchHighlights from './SearchHighlights';
import type { SearchHit } from '../pdf/search';
import PdfLinks from './PdfLinks';
import type { TextMarkupSelection } from '../pdf/comments';
import type { ColorCommand, FontCommand, FontSelection, InstalledFont } from './FontPicker';
import type { OriginalPdfObject, OriginalPdfText } from '../types';
import OriginalTextEditor, { resolveTextFont, type TextEdit } from './OriginalTextEditor';
import OriginalObjectLayer from './OriginalObjectLayer';
import useOriginalDragPreview from './useOriginalDragPreview';
import { transformedObject, transformedText, isOriginalDeleted, stageObjectPatch } from '../pdf/original-transforms';
import type { OriginalTransform } from '../types';
import type { OriginalObjectChange, OriginalObjectSelection } from '../types';

export type Zoom = 'fit' | number;
export type PageSize = { width: number; height: number };
export type PendingPoint = { page: number; x: number; y: number; replyTo?: string };

export function pageScale(size: PageSize, zoom: Zoom, viewerWidth: number): number {
  return zoom === 'fit'
    ? Math.max(0.2, Math.min(1.8, (viewerWidth - 96) / size.width))
    : zoom;
}

type Props = {
  searchHits?: SearchHit[];
  searchActive?: SearchHit;
  searchOverlayText: Map<string, string>;
  onRevealFind: (hit: SearchHit, marker: HTMLElement) => void;
  document: PDFDocumentProxy;
  onRenderSettled?: (document: PDFDocumentProxy, page: number) => void;
  getSourceBytes: () => Uint8Array;
  inspectOriginalText: boolean;
  objectEditingBusy: boolean;
  originalObjectSelection: OriginalObjectSelection | null;
  onSelectOriginalObject: (selection: OriginalObjectSelection | null, toggle?: boolean) => void;
  editSelection: EditSelection[];
  onSelectEditObjects:(items:EditSelection[])=>void;
  onMoveEditSelection:(dx:number,dy:number)=>Promise<void>;
  onCopyEditSelection:(cut?:boolean)=>void;
  onDeleteEditSelection:()=>void;
  onSelectNativeText: (item: EditSelection, toggle?: boolean) => void;
  onEditOriginalObject: (selection: OriginalObjectSelection, change: OriginalObjectChange) => Promise<void>;
  onCommitOriginalText: (pageIndex: number, objectIndex: number, oldText: string, nextText: string, fontChoice: string, color?: number[]) => Promise<void>;
  onFontEditChange: (selection: FontSelection | null) => void;
  fontCommand: FontCommand | null;
  colorCommand: ColorCommand | null;
  installedFonts: InstalledFont[];
  paragraphRequest: {indices: number[]} | null;
  onRequestHandled: () => void;
  onReplaceParagraph: (pageIndex: number, sources: OriginalPdfText[], replacement: OverlayObject, overlayIds?: string[]) => void;
  originalTransforms: OriginalTransform[];
  pageNumber: number;
  sourcePageNumber: number;
  rotation: number;
  size: PageSize;
  zoom: Zoom;
  viewerWidth: number;
  viewerRef: RefObject<HTMLDivElement | null>;
  comments: PdfComment[];
  selectedId: string | null;
  popupCommentId: string | null;
  onCloseComment: () => void;
  onOpenCommentSidebar: (id: string) => void;
  commentsActive: boolean;
  markingText: boolean;
  insertingText: boolean;
  onMark: (selection: TextMarkupSelection[]) => void;
  selectingLinks: boolean;
  editActive: boolean;
  onLinkMenu: (x: number, y: number, selection: TextMarkupSelection[]) => void;
  onNavigateLink: (sourcePage: number) => void;
  onCommentColor: (comment: PdfComment, color: string, remember?: boolean) => void;
  onAddMarkupComment: (comment: PdfComment) => void;
  onDeleteMarkup: (comment: PdfComment) => void;
  onReplyComment: (comment: PdfComment) => void;
  recentColors: string[];
  commentEditingDisabled: boolean;
  placing: boolean;
  pendingPoint: PendingPoint | null;
  pageId: string;
  signatures: PlacedSignature[];
  selectedSignatureId: string | null;
  placingSignature: SavedSignature | null;
  registerPage: (page: number, element: HTMLDivElement | null) => void;
  onMeasure: (page: number, size: PageSize) => void;
  onPlace: (page: number, x: number, y: number) => void;
  onSelectComment: (id: string) => void;
  onAddSignature: (pageId: string, placement: Pick<PlacedSignature, 'x' | 'y' | 'width' | 'height'>) => void;
  onUpdateSignature: (id: string, placement: Pick<PlacedSignature, 'x' | 'y' | 'width' | 'height'>) => void;
  onSelectSignature: (id: string | null) => void;
  onDeleteSignature: (id: string) => void;
  overlayTool: OverlayTool | null;
  moveOnly: boolean;
  drawActive: boolean;
  overlayColor: string;
  overlayLineWidth: number;
  drawStyle: Pick<OverlayObject, 'fill' | 'fillHidden' | 'opacity' | 'radius' | 'radiusCorners'>;
  overlayFontSize: number;
  textAppearance: TextAppearance;
  overlayFontChoice: OverlayObject['fontChoice'];
  overlayImage: PendingImage | null;
  overlays: OverlayObject[];
  selectedOverlayId: string | null;
  onAddOverlay: (object: OverlayObject) => void;
  onUpdateOverlay: (object: OverlayObject) => void;
  onDeleteOverlay: (id: string) => void;
  onSelectOverlay: (id: string | null, toggle?: boolean) => void;
  onError: (message: string) => void;
};

export default function PdfPage({
  searchHits, searchActive, searchOverlayText, onRevealFind, paragraphRequest, onRequestHandled, onReplaceParagraph, editSelection, onSelectEditObjects, onSelectNativeText, onMoveEditSelection, onCopyEditSelection, onDeleteEditSelection, document, getSourceBytes, originalTransforms, inspectOriginalText, objectEditingBusy, originalObjectSelection, onSelectOriginalObject, onEditOriginalObject, onCommitOriginalText, onFontEditChange, fontCommand, colorCommand, installedFonts, pageNumber, sourcePageNumber, rotation, size, zoom, viewerWidth, viewerRef, comments, selectedId,
  popupCommentId, onCloseComment, onOpenCommentSidebar, commentsActive, markingText, insertingText, onMark, selectingLinks, editActive, onLinkMenu, onNavigateLink, onCommentColor, onAddMarkupComment, onDeleteMarkup, onReplyComment, recentColors, commentEditingDisabled,
  placing, pendingPoint, pageId, signatures, selectedSignatureId, placingSignature,
  registerPage, onMeasure, onPlace, onSelectComment, onAddSignature, onUpdateSignature, onSelectSignature, onDeleteSignature,
  overlayTool, moveOnly, drawActive, overlayColor, overlayLineWidth, drawStyle, overlayFontSize, textAppearance, overlayFontChoice, overlayImage, overlays, selectedOverlayId,
  onAddOverlay, onUpdateOverlay, onDeleteOverlay, onSelectOverlay, onError, onRenderSettled
}: Props) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reviewViewport, retainReview] = useState<PageViewport | null>(null);
  const [near, setNear] = useState(false);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [ready, setReady] = useState(false);
  const [originalObjects,setOriginalObjects]=useState<OriginalPdfObject[]>([]);
  const [originalText, setOriginalText] = useState<OriginalPdfText[]>([]);
  const [editingOriginal, setEditingOriginal] = useState<TextEdit | null>(null);
  const editingOriginalRef = useRef<typeof editingOriginal>(null);
  const [paragraphDraft, setParagraphDraft] = useState<(Paragraph & {caret?: {x:number; y:number}}) | null>(null);
  const pendingParagraph = useRef(0);
  const [preparingParagraph, setPreparingParagraph] = useState<string | null>(null);
  const blockKey = (block:Paragraph) => block.sources.length ? String(block.sources[0].index) : block.overlayIds![0];
  useEffect(() => {
    setPreparingParagraph(null);
    const cancel = () => { pendingParagraph.current++; setPreparingParagraph(null); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', key);
    return () => { pendingParagraph.current++; window.removeEventListener('pointerdown', cancel, true); window.removeEventListener('keydown', key); };
  }, [getSourceBytes, originalTransforms, overlayTool, viewport]);
  const withoutParagraph = useCallback((block:Paragraph) => block.sources.reduce((changes,source) =>
    stageObjectPatch(changes,sourcePageNumber-1,source.index,{deleted:true,text:source.text}),originalTransforms),
    [sourcePageNumber,originalTransforms]);
  const previewTransforms = useMemo(() => paragraphDraft ? withoutParagraph(paragraphDraft) : originalTransforms,[paragraphDraft,withoutParagraph,originalTransforms]);
  const livePreview = useOriginalDragPreview(viewport, getSourceBytes, sourcePageNumber - 1, near && editActive && overlayTool === 'select', canvasRef, previewTransforms);
  const beginParagraph = async (block: Paragraph, caret?: {x:number;y:number}) => {
    if (!viewport) return;
    const request = ++pendingParagraph.current;
    setPreparingParagraph(blockKey(block));
    const changes = withoutParagraph(block);
    const object = block.object;
    const face = resolveTextFont(object.fontChoice || 'helvetica','',object.text || '',installedFonts,object);
    try {
      // Decode the page without the source text and load its editing font before
      // exposing the editor. The layout effect can install both in one paint.
      await Promise.all([block.sources.length ? livePreview.prepareScene(block.sources.at(-1)!.index, changes) : Promise.resolve(),
        window.document.fonts.load(`${face.fontStyle} ${face.fontWeight} ${object.fontSize}px ${face.family}`, object.text)]);
      if (pendingParagraph.current === request)
        setParagraphDraft({...block, caret, object:{...object,id:crypto.randomUUID()}});
    } catch (cause) {
      if (pendingParagraph.current === request) onError(`Could not prepare this text block: ${cause instanceof Error ? cause.message : cause}`);
    } finally {
      if (pendingParagraph.current === request) setPreparingParagraph(null);
    }
  };
  const groupDrag=useEditSelectionDrag({moveOnly,selection:editSelection,pageId,viewport,stage:stageRef,overlays,preview:livePreview,
    disabled:Boolean(paragraphDraft)||objectEditingBusy||!editActive||(overlayTool!=='select'&&overlayTool!=='text'),onMove:onMoveEditSelection,onCopy:onCopyEditSelection,onDelete:onDeleteEditSelection,onError});
  const [signatureCursor, setSignatureCursor] = useState<{ x: number; y: number } | null>(null);
  const [signatureMenu, setSignatureMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const dragRef = useRef<{ id: string; mode: 'move' | 'resize'; startX: number; startY: number; placement: PlacedSignature } | null>(null);

  useEffect(() => { if (signatureMenu && selectedSignatureId !== signatureMenu.id) setSignatureMenu(null); }, [signatureMenu, selectedSignatureId]);
  useEffect(() => {
    if (!inspectOriginalText || !near) { setOriginalText([]); return; }
    let cancelled = false;
    window.aster.listOriginalText(getSourceBytes(), sourcePageNumber - 1).then((objects) => {
      if (!cancelled) setOriginalText(objects.filter((object) => !/[\r\n]/.test(object.text) && !/^[•●○◦▪▫■□◆◇‣⁃∙·➢➤✓✔]$/u.test(object.text.trim())));
    }).catch((cause) => { if (!cancelled) onError(`Could not inspect original text on page ${pageNumber}: ${cause instanceof Error ? cause.message : String(cause)}`); });
    return () => { cancelled = true; };
  }, [inspectOriginalText, near, getSourceBytes, sourcePageNumber, pageNumber, onError]);
  const finishOriginalText = (commit: boolean) => {
    const current = editingOriginalRef.current;
    if (!current) return;
    editingOriginalRef.current = null; setEditingOriginal(null); onFontEditChange(null);
    const originalEntry = originalText.find((object) => object.index === current.index);
    const original = originalEntry && transformedText(originalEntry, originalTransforms, sourcePageNumber - 1);
    const colorChanged = original && current.color.some((value, index) => value !== original.color[index]);
    if (commit && (current.value !== current.text || current.fontChoice !== 'original' || colorChanged))
      return onCommitOriginalText(sourcePageNumber - 1, current.index, current.text, current.value, current.fontChoice,
        colorChanged ? current.color.slice(0, 3) : undefined);
  };
  useLayoutEffect(() => {
    const current = editingOriginalRef.current;
    if (!current || !colorCommand || colorCommand.pageId !== pageId || colorCommand.index !== current.index) return;
    const next = { ...current, color: [1, 3, 5].map((offset) => parseInt(colorCommand.color.slice(offset, offset + 2), 16)).concat(current.color[3]) };
    editingOriginalRef.current = next; setEditingOriginal(next);
  }, [colorCommand, pageId]);
  useLayoutEffect(() => {
    if (!fontCommand || fontCommand.overlayId || fontCommand.pageId !== pageId || editingOriginalRef.current?.index !== fontCommand.index) return;
    const next = { ...editingOriginalRef.current, fontChoice: fontCommand.choice };
    editingOriginalRef.current = next; setEditingOriginal(next);
  }, [fontCommand, pageId]);
  useEffect(() => {
    if (!editingOriginal) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (target.closest('.original-text-editor, [data-font-picker], [data-added-text-controls]')) return;
      finishOriginalText(true);
    };
    window.document.addEventListener('pointerdown', outside);
    const unsubscribe = onFinishInlineEdit(() => finishOriginalText(true));
    return () => { window.document.removeEventListener('pointerdown', outside); unsubscribe(); };
  }, [editingOriginal]);

  const paragraphBlocks = useMemo(() => {
    if (!viewport || !inspectOriginalText) return [];
    const candidates = originalText.filter(text => !isOriginalDeleted(originalTransforms, sourcePageNumber-1, text.index))
      .map(text => transformedText(text, originalTransforms, sourcePageNumber-1));
    const native = detectParagraphs(candidates, viewport, viewport.width / size.width, pageId, installedFonts);
    return joinParagraphFrames(native,overlays,size.width,size.height,installedFonts);
  }, [viewport, inspectOriginalText, originalText, originalTransforms, sourcePageNumber, size.width, size.height, pageId, installedFonts, overlays]);

  useEffect(() => {
    if (!paragraphRequest) return;
    onRequestHandled();
    const selected = originalText.filter(source => paragraphRequest.indices.includes(source.index) &&
      !isOriginalDeleted(originalTransforms, sourcePageNumber-1, source.index))
      .map(source => transformedText(source, originalTransforms, sourcePageNumber-1));
    const blocks = viewport && detectParagraphs(selected, viewport, viewport.width / size.width, pageId, installedFonts, true);
    if (blocks?.length !== 1 || blocks[0].sources.length !== paragraphRequest.indices.length) {
      onError('Select horizontal text with the same font, size, and color on one page.');
      return;
    }
    void beginParagraph(blocks[0]);
  }, [paragraphRequest]);
  const setSheet = useCallback((element: HTMLDivElement | null) => {
    sheetRef.current = element;
    registerPage(pageNumber, element);
  }, [pageNumber, registerPage]);

  useEffect(() => {
    const viewer = viewerRef.current;
    const sheet = sheetRef.current;
    if (!viewer || !sheet) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: viewer,
      rootMargin: '1000px 0px'
    });
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [viewerRef]);

  useEffect(() => {
    if (!near) {
      setReady(false);
      setViewport(null);
      const canvas = canvasRef.current;
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      return;
    }
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    (async () => {
      try {
        const page = await document.getPage(sourcePageNumber);
        if (cancelled) return;
        const natural = page.getViewport({ scale: 1 });
        onMeasure(sourcePageNumber, { width: natural.width, height: natural.height });
        const displaySize = rotation % 180 ? { width: natural.height, height: natural.width } : natural;
        const currentViewport = page.getViewport({ scale: pageScale(displaySize, zoom, viewerWidth), rotation: natural.rotation + rotation });
        // Render offscreen so PDF.js never clears or partially paints the
        // visible page. Publish the complete bitmap in one browser frame.
        const canvas = window.document.createElement('canvas');
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.ceil(currentViewport.width * pixelRatio);
        canvas.height = Math.ceil(currentViewport.height * pixelRatio);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas rendering is unavailable.');
        const annotations = await page.getAnnotations({ intent: 'display' });
        if (cancelled) return;
        const noteIds = new Set(annotations.filter((annotation) =>
          annotation.annotationType === AnnotationType.TEXT || annotation.annotationType === AnnotationType.POPUP
        ).map((annotation) => annotation.id));
        for (const comment of readPageComments(annotations, pageNumber)) {
          if (markupKind(comment.kind) && comment.quadPoints?.length) noteIds.add(comment.id);
        }
        let insideNote = false;
        renderTask = page.render({
          canvas, canvasContext: context, viewport: currentViewport,
          transform: [pixelRatio, 0, 0, pixelRatio, 0, 0],
          // Interactive notes and text markups are drawn separately so color,
          // deletion and visibility update immediately without repainting the PDF.
          operationsFilter: (index, operators) => {
            const operation = operators.fnArray[index];
            if (operation === OPS.beginAnnotation) insideNote = noteIds.has(operators.argsArray[index]?.[0]);
            if (operation === OPS.endAnnotation) {
              const render = !insideNote;
              insideNote = false;
              return render;
            }
            return !insideNote;
          }
        });
        await renderTask.promise;
        if (cancelled || !canvasRef.current) return;
        const visible = canvasRef.current;
        const visibleContext = visible.getContext('2d');
        if (!visibleContext) throw new Error('Canvas rendering is unavailable.');
        visible.width = canvas.width;
        visible.height = canvas.height;
        visibleContext.drawImage(canvas, 0, 0);
        livePreview.painted(getSourceBytes());
        setViewport(currentViewport);
        setReady(true);
      } catch (cause) {
        if (!cancelled) onError(`Could not render page ${pageNumber}: ${cause instanceof Error ? cause.message : String(cause)}`);
      } finally {
        if (!cancelled) onRenderSettled?.(document, pageNumber);
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [document, sourcePageNumber, pageNumber, rotation, near, zoom, viewerWidth, onMeasure, onError, onRenderSettled]);

  const scale = pageScale(size, zoom, viewerWidth);
  const activeViewport = viewport && Math.abs(viewport.width - size.width * scale) < 1
    && Math.abs(viewport.height - size.height * scale) < 1 ? viewport : null;
  const width = activeViewport?.width ?? size.width * scale;
  const height = activeViewport?.height ?? size.height * scale;
  // Keep selected text available for copy while off-screen canvases are released.
  const selectionViewport = commentsActive && reviewViewport &&
    Math.abs(reviewViewport.width-width)<1 && Math.abs(reviewViewport.height-height)<1
    ? reviewViewport : near && ready ? activeViewport : null;
  const range = useTextRange(pageNumber,activeViewport,inspectOriginalText && !moveOnly && !paragraphDraft && !editingOriginal,()=>onSelectEditObjects([]));
  const blocksByIndex = new Map<number, Paragraph>();
  const grouped = paragraphBlocks.filter(block => block.sources.length + (block.overlayIds?.length ?? 0) > 1);
  for (const block of paragraphBlocks) for (const item of block.sources) blocksByIndex.set(item.index,block);
  const groupedIndices = new Set(grouped.flatMap(block=>block.sources.map(item=>item.index)));
  const selectionCandidates:SelectionCandidate[]=[];
  if(activeViewport){
    const addNative=(index:number,box:number[],text?:string)=>{const a=activeViewport.convertToViewportPoint(box[0],box[1]),b=activeViewport.convertToViewportPoint(box[2],box[3]);selectionCandidates.push({selection:{kind:'native',pageId,pageIndex:sourcePageNumber-1,index,box,...(text!==undefined?{text}:{})},x:Math.min(a[0],b[0]),y:Math.min(a[1],b[1]),width:Math.abs(b[0]-a[0]),height:Math.abs(b[1]-a[1])});};
    for(const original of originalObjects)if(!isOriginalDeleted(originalTransforms,sourcePageNumber-1,Number(original.id))){const o=transformedObject(original,originalTransforms,sourcePageNumber-1);addNative(Number(o.id),o.box);}
    for(const original of originalText)if(!isOriginalDeleted(originalTransforms,sourcePageNumber-1,original.index)){const o=transformedText(original,originalTransforms,sourcePageNumber-1);addNative(o.index,o.box,o.text);}
    for(const object of overlays)if(!object.hidden&&!object.locked&&!isDrawingObject(object)){
      const o=object.kind==='text'?{...object,...textOverlaySize(object,width/scale,height/scale,installedFonts)}:object;
      selectionCandidates.push({selection:{kind:'overlay',id:o.id,pageId},x:o.x*width,y:o.y*height,width:o.width*width,height:o.height*height});
    }
  }
  const blockSelection = (block: Paragraph) => {
    const frameId = pageId + ':' + blockKey(block);
    const items: EditSelection[] = block.sources.map(({index,box,text}) =>
      ({kind:'native',pageId,pageIndex:sourcePageNumber-1,index,box,text,frameId}));
    for (const id of block.overlayIds || []) items.push({kind:'overlay',id,pageId,frameId});
    return items;
  };
  const moveTarget = '[data-original-object],[data-original-text-index],[data-overlay-id],.edit-selection-frame';
  const startMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const hit = (event.target as Element).closest<HTMLElement>(moveTarget);
    if (!hit || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (objectEditingBusy || paragraphDraft || editingOriginal) return;
    if (hit.matches('.edit-selection-frame')) { groupDrag.down(event); return; }

    const {originalTextIndex,originalObject,overlayId} = hit.dataset;
    const block = hit.matches('.paragraph-hit') && (originalTextIndex !== undefined
      ? blocksByIndex.get(Number(originalTextIndex))
      : grouped.find(group => group.overlayIds?.includes(overlayId!)));
    const items = block ? blockSelection(block) : selectionCandidates.map(c=>c.selection).filter(item =>
      item.kind === 'overlay' ? item.id === overlayId : item.index === Number(originalObject ?? originalTextIndex));
    if (!items.length) return;
    const includes = (item:EditSelection, list:EditSelection[]) => list.some(other => other.pageId === item.pageId &&
      (item.kind === 'overlay' ? other.kind === 'overlay' && other.id === item.id : other.kind === 'native' && other.index === item.index));
    const selected = items.every(item=>includes(item,editSelection));
    if (event.ctrlKey || event.metaKey) {
      const rest = editSelection.filter(item=>!includes(item,items));
      onSelectEditObjects(selected ? rest : [...rest,...items]);
      return;
    }
    // Pointerdown selects the entire frame. The drag hook starts on movement
    // and uses the updated selection, including previously selected groups.
    if (!selected) onSelectEditObjects(items);
    groupDrag.down(event);
  };
  const marquee=useMarqueeSelection({enabled:near&&Boolean(activeViewport)&&editActive&&overlayTool==='select'&&!selectingLinks&&!objectEditingBusy,
    stage:stageRef,width,height,candidates:selectionCandidates,selection:editSelection,onSelect:items=>{
      onSelectEditObjects(items);
      if(!moveOnly&&items.length===1&&items[0].kind==='native'){
        const item=items[0],object=originalObjects.find(o=>item.pageId===pageId&&Number(o.id)===item.index);
        if(object)onSelectOriginalObject({pageId,pageIndex:sourcePageNumber-1,object:transformedObject(object,originalTransforms,sourcePageNumber-1)});
      }
    }});
  useEffect(() => {
    if (stageRef.current && activeViewport) return registerSelectionPage(stageRef.current, pageNumber, activeViewport);
  }, [activeViewport, pageNumber]);

  const choosePoint = (event: MouseEvent<HTMLDivElement>) => {
    if (!activeViewport || !stageRef.current) return;
    setSignatureMenu(null);
    const bounds = stageRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(activeViewport.width, event.clientX - bounds.left));
    const y = Math.max(0, Math.min(activeViewport.height, event.clientY - bounds.top));
    if (placingSignature) {
      const box = signatureBox(x, y);
      onAddSignature(pageId, { x: box.left / activeViewport.width, y: box.top / activeViewport.height,
        width: box.width / activeViewport.width, height: box.height / activeViewport.height });
      setSignatureCursor(null);
      return;
    }
    if (!placing) { onSelectSignature(null); return; }
    const [pdfX, pdfY] = activeViewport.convertToPdfPoint(x, y);
    onPlace(pageNumber, pdfX, pdfY);
  };

  const signatureBox = (x: number, y: number) => {
    const maxWidth = Math.min(180 * scale, width * 0.7);
    const aspect = placingSignature?.aspect || 3;
    const boxWidth = Math.min(maxWidth, height * 0.55 * aspect);
    const boxHeight = boxWidth / aspect;
    return { left: Math.max(0, Math.min(width - boxWidth, x - boxWidth / 2)),
      top: Math.max(0, Math.min(height - boxHeight, y - boxHeight / 2)), width: boxWidth, height: boxHeight };
  };

  const moveSignature = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !activeViewport) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const original = drag.placement;
    if (drag.mode === 'move') {
      onUpdateSignature(drag.id, { x: Math.max(0, Math.min(1 - original.width, original.x + dx / width)),
        y: Math.max(0, Math.min(1 - original.height, original.y + dy / height)), width: original.width, height: original.height });
    } else {
      const aspect = original.width * width / (original.height * height);
      const widthDelta = Math.abs(dx) >= Math.abs(dy * aspect) ? dx : dy * aspect;
      const maxWidth = Math.min((1 - original.x) * width, (1 - original.y) * height * aspect);
      const nextWidth = Math.max(Math.min(40, maxWidth), Math.min(maxWidth, original.width * width + widthDelta));
      onUpdateSignature(drag.id, { x: original.x, y: original.y, width: nextWidth / width, height: nextWidth / aspect / height });
    }
  };

  return <div className="page-sheet" data-page-number={pageNumber} ref={setSheet}>
    <span className="page-label">{t("Page")} {pageNumber}</span>
    <div className={`page-stage ${commentsActive ? 'review-page' : ''} ${moveOnly ? 'move-only' : editActive ? 'edit-select' : ''} ${placing || placingSignature ? 'is-placing' : ''}${editingOriginal ? ' is-editing-text' : ''}`} ref={stageRef} onClick={choosePoint} onClickCapture={event=>{if(moveOnly && (event.target as Element).closest(moveTarget)){event.preventDefault();event.stopPropagation();return;}if(range.suppress.current){event.stopPropagation();return;}marquee.click(event);}} onPointerDownCapture={event=>{
        if (marquee.down(event)) return;
        if (moveOnly) { startMove(event); return; }
        const hit=(event.target as Element).closest<HTMLElement>('.paragraph-hit,.text-frame-interior');
        if (!hit) return;
        const index=hit.closest('[data-original-text-index]')?.getAttribute('data-original-text-index');
        const id=hit.closest('[data-overlay-id]')?.getAttribute('data-overlay-id');
        const block=index!=null ? blocksByIndex.get(Number(index)) : id ?
          paragraphBlocks.find(block=>block.overlayIds?.includes(id)) ?? {overlayIds:[id]} : undefined;
        if(block) range.begin(event,block);
      }} onPointerMoveCapture={event=>{if(!marquee.move(event))groupDrag.move(event);}} onPointerUpCapture={event=>{if(!marquee.up(event))groupDrag.up(event);}} onPointerCancelCapture={()=>{if(!marquee.cancel())groupDrag.cancel();}} onLostPointerCapture={()=>marquee.cancel()}
      onContextMenuCapture={event => {
        if(moveOnly && (event.target as Element).closest(moveTarget)){event.preventDefault();event.stopPropagation();return;}
        if(groupDrag.context(event))return;
        if (!editActive || (event.target as Element).closest('[data-original-object], .original-object-frame, [data-overlay-kind="image"], .editable-signature')) return;
        const selection = selectedPdfText();
        if (!selection.length && !selectingLinks) return;
        event.preventDefault(); event.stopPropagation(); onLinkMenu(event.clientX, event.clientY, selection);
      }}
      onPointerMove={(event) => { if (placingSignature && activeViewport && stageRef.current) {
        const bounds = stageRef.current.getBoundingClientRect();
        setSignatureCursor({ x: event.clientX - bounds.left, y: event.clientY - bounds.top });
      } }} onPointerLeave={() => setSignatureCursor(null)} style={{ width, height }}>
      <canvas ref={canvasRef} width={0} height={0} style={{ display: ready ? 'block' : 'none', width, height }} />
      <div ref={livePreview.element} className="original-drag-preview" aria-hidden="true" />
      {activeViewport && <OriginalObjectLayer enabled={near && editActive && overlayTool === 'select' && !selectingLinks} busy={objectEditingBusy}
        getSourceBytes={getSourceBytes} pageId={pageId} pageIndex={sourcePageNumber-1} viewport={activeViewport}
        selections={editSelection} onObjectsChange={setOriginalObjects} selection={moveOnly ? null : originalObjectSelection} onSelect={onSelectOriginalObject} onChange={onEditOriginalObject} onError={onError} livePreview={livePreview} transforms={originalTransforms} />}
      {inspectOriginalText && activeViewport && <div className="original-text-layer" aria-label={t("Original PDF text")}>
        {range.visual}
        {grouped.map(block => {
          const frame = block.object;
          const items = blockSelection(block);
          const frameId = items[0].frameId;
          const selected = items.every(item=>editSelection.some(s=>s.pageId===pageId && (s.kind==='native'
            ? item.kind==='native' && item.index===s.index : item.kind==='overlay' && item.id===s.id)));
          // Include descenders and diacritics outside the nominal font height.
          const ys = block.sources.flatMap(({box}) => [activeViewport.convertToViewportPoint(box[0],box[1])[1],
            activeViewport.convertToViewportPoint(box[2],box[3])[1]]);
          const top = Math.min(frame.y*height,...ys);
          const bottom = Math.max((frame.y+frame.height)*height,...ys);
          return <button key={frameId} className="paragraph-hit" type="button" data-original-text-index={block.sources[0]?.index}
            data-overlay-id={!block.sources.length ? block.overlayIds?.[0] : undefined}
            aria-label={t("Edit paragraph: {0}", frame.text)} aria-pressed={selected} aria-busy={preparingParagraph === blockKey(block)}
            style={{left:frame.x*width,top,width:frame.width*width,height:bottom-top}}
            disabled={objectEditingBusy || Boolean(paragraphDraft)}
            onPointerDown={e=>{e.stopPropagation();e.preventDefault();}}
            onClick={event=>{
              event.stopPropagation();
              if (range.suppress.current) return;
              if (event.ctrlKey || event.metaKey) {
                const bounds = stageRef.current!.getBoundingClientRect();
                const [x,y] = activeViewport.convertToPdfPoint(event.clientX-bounds.left,event.clientY-bounds.top);
                const distance = (item:EditSelection) => {
                  if (item.kind !== 'native') return Infinity;
                  const [l,b,r,t] = item.box;
                  return Math.hypot(Math.max(0,l-x,x-r),Math.max(0,b-y,y-t));
                };
                const nearest = items.reduce((a,b)=>distance(a)<=distance(b)?a:b);
                onSelectNativeText({...nearest,frameId:undefined},true);
              } else if (event.detail === 1) {
                window.getSelection()?.removeAllRanges();
                onSelectEditObjects(items);
              } else {
                onSelectEditObjects([]);
                void beginParagraph(block,event.detail ? {x:event.clientX,y:event.clientY} : undefined);
              }
            }} />;
        })}
        {editSelection.map(item=>{
          if(item.pageId!==pageId || item.kind!=='native' || !groupedIndices.has(item.index) || item.frameId) return null;
          const [a,b]=activeViewport.convertToViewportPoint(item.box[0],item.box[1]);
          const [c,d]=activeViewport.convertToViewportPoint(item.box[2],item.box[3]);
          return <span key={item.index} className="selected-text-fragment" style={{left:Math.min(a,c),top:Math.min(b,d),width:Math.abs(c-a),height:Math.abs(d-b)}}/>;
        })}
        {originalText.filter(original=>!groupedIndices.has(original.index) && !isOriginalDeleted(originalTransforms,sourcePageNumber-1,original.index)).map((original) => {
          const object = transformedText(original, originalTransforms, sourcePageNumber - 1);
          const a = activeViewport.convertToViewportPoint(object.box[0], object.box[1]);
          const b = activeViewport.convertToViewportPoint(object.box[2], object.box[3]);
          const left = Math.min(a[0], b[0]), top = Math.min(a[1], b[1]);
          const boxWidth = Math.max(12, Math.abs(a[0] - b[0])); const boxHeight = Math.max(12, Math.abs(a[1] - b[1]));
          return <svg key={object.index} data-original-text-index={object.index} className={`original-text-frames${editingOriginal?.index === object.index ? ' is-editing' : ''}`} width={width} height={height}
            aria-label={t("Original text frame: {0}", object.text)}>
            <TextFrame native x={left} y={top} width={boxWidth} height={boxHeight} selected={editingOriginal?.index === object.index || editSelection.some(s => s.kind === 'native' && s.pageId === pageId && s.index === object.index)}
              onInteriorClick={(event) => { event.stopPropagation(); if (range.suppress.current || objectEditingBusy) return; if (event.detail === 1 || event.ctrlKey || event.metaKey) { onSelectNativeText({kind:'native',pageId,pageIndex:sourcePageNumber-1,index:object.index,box:object.box,text:object.text},event.ctrlKey || event.metaKey); return; }
                onSelectEditObjects([]);
                const next = { ...object, value: object.text, fontChoice: 'original' as const };
                editingOriginalRef.current = next; setEditingOriginal(next);
                onFontEditChange({ pageId, index: object.index, fontName: object.fontName, choice: 'original',
                  fontSize: object.fontSize * Math.hypot(object.matrix[0], object.matrix[1]),
                  color: '#' + object.color.slice(0, 3).map((value) => value.toString(16).padStart(2, '0')).join('') }); }}
              onBorderPointerDown={(event) => { event.stopPropagation(); if (event.button !== 0 || objectEditingBusy) return;
                onSelectNativeText({kind:'native',pageId,pageIndex:sourcePageNumber-1,index:object.index,box:object.box,text:object.text},event.ctrlKey || event.metaKey);
              }} />
          </svg>;
        })}
        {editingOriginal && <OriginalTextEditor edit={editingOriginal} viewport={activeViewport} canvas={canvasRef.current} fonts={installedFonts}
          onChange={(value) => { const next = { ...editingOriginalRef.current!, value };
            editingOriginalRef.current = next; setEditingOriginal(next); }} onFinish={finishOriginalText} />}
      </div>}
      {activeViewport && <OverlayLayer paragraphCaret={paragraphDraft?.caret} paragraphDraft={paragraphDraft?.object} onFinishParagraph={replacement => {
          if (replacement && paragraphDraft) onReplaceParagraph(sourcePageNumber-1, paragraphDraft.sources, replacement, paragraphDraft.overlayIds);
          setParagraphDraft(null);
        }} pageId={pageId} width={width} height={height} scale={scale} tool={overlayTool} drawActive={drawActive}
        fontSize={overlayFontSize} fontChoice={overlayFontChoice} viewport={activeViewport} fonts={installedFonts}
        textAppearance={textAppearance}
        fontCommand={fontCommand} onFontEditChange={onFontEditChange}
        color={overlayColor} lineWidth={overlayLineWidth} drawStyle={drawStyle} image={overlayImage} blockMembers={paragraphBlocks.flatMap(block=>block.overlayIds || [])}
        objects={paragraphDraft?.overlayIds ? overlays.filter(item=>!paragraphDraft.overlayIds!.includes(item.id)) : overlays}
        selectedIds={editSelection.filter(s=>s.kind==='overlay').map(s=>s.id)} selectedId={moveOnly ? null : selectedOverlayId} onAdd={onAddOverlay} onUpdate={onUpdateOverlay} onDelete={onDeleteOverlay} onSelect={onSelectOverlay} />}
      {groupDrag.frame}{groupDrag.popup}{marquee.visual}
      {near && !ready && <span className="page-rendering">{t("Rendering page")} {pageNumber}…</span>}
      {activeViewport && comments.filter(comment => markupKind(comment.kind) && comment.quadPoints?.length).map(comment =>
        <CommentMarkup key={`markup-${comment.id}`} comment={comment} viewport={activeViewport}
          onSelect={() => onSelectComment(comment.id)} />)}
      {near && ready && activeViewport && searchHits && <SearchHighlights pdf={document} sourcePage={sourcePageNumber}
        viewport={activeViewport} hits={searchHits} active={searchActive} overlayText={searchOverlayText} reveal={onRevealFind}/>}
      {selectionViewport && (commentsActive || selectingLinks) && !placing && <PdfTextSelection pdf={document} sourcePage={sourcePageNumber} page={pageNumber}
        viewport={selectionViewport} retain={retainReview} reviewing={commentsActive} getSourceBytes={getSourceBytes} marking={markingText} inserting={insertingText} onMark={onMark} onError={onError} onClickMarkup={(x, y) => {
          const comment = markupAtPoint(comments, selectionViewport, x, y);
          if (comment) onSelectComment(comment.id);
          return Boolean(comment);
        }} />}
      {near && ready && activeViewport && <PdfLinks pdf={document} sourcePage={sourcePageNumber} viewport={activeViewport}
        selecting={editActive || markingText || placing || Boolean(overlayTool) || Boolean(placingSignature)}
        onNavigate={onNavigateLink} onError={onError} />}
      {activeViewport && comments.map((comment) => {
        const first = activeViewport.convertToViewportPoint(comment.rect[0], comment.rect[1]);
        const second = activeViewport.convertToViewportPoint(comment.rect[2], comment.rect[3]);
        return <CommentPin key={comment.id} comment={comment} left={Math.min(first[0], second[0])} top={Math.min(first[1], second[1])}
          selected={selectedId === comment.id} open={popupCommentId === comment.id && selectedId === comment.id}
          viewerRef={viewerRef} onSelect={() => onSelectComment(comment.id)} onClose={onCloseComment}
          onAddComment={() => onAddMarkupComment(comment)} onDelete={() => onDeleteMarkup(comment)}
          onReply={() => onReplyComment(comment)}
          onOpenSidebar={() => onOpenCommentSidebar(comment.id)} onColor={(color, remember) => onCommentColor(comment, color, remember)} recentColors={recentColors} colorDisabled={commentEditingDisabled} />;
      })}
      {activeViewport && pendingPoint?.page === pageNumber && !pendingPoint.replyTo && (() => {
        const [left, top] = activeViewport.convertToViewportPoint(pendingPoint.x, pendingPoint.y);
        return <span className="pending-pin" style={{ left, top }}><MessageSquare size={14} fill="currentColor" /></span>;
      })()}
      {activeViewport && signatures.map((signature) => <div key={signature.id} data-signature-id={signature.id}
        className={`editable-signature ${selectedSignatureId === signature.id ? 'selected' : ''}`}
        style={{ left: signature.x * width, top: signature.y * height, width: signature.width * width, height: signature.height * height }}
        onClick={(event) => { event.stopPropagation(); onSelectSignature(signature.id); }}
        onPointerDown={(event) => { event.stopPropagation(); if (event.button !== 0) return; onSelectSignature(signature.id); setSignatureMenu(null);
          dragRef.current = { id: signature.id, mode: 'move', startX: event.clientX, startY: event.clientY, placement: signature };
          event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={moveSignature} onPointerUp={() => { dragRef.current = null; }} onPointerCancel={() => { dragRef.current = null; }}
        onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onSelectSignature(signature.id);
          const bounds = stageRef.current!.getBoundingClientRect(); setSignatureMenu({ id: signature.id,
            x: Math.max(0, Math.min(width - 140, event.clientX - bounds.left)),
            y: Math.max(0, Math.min(height - 40, event.clientY - bounds.top)) }); }}>
        <img src={signature.dataUrl} alt={t("Pending signature")} draggable={false} />
        {selectedSignatureId === signature.id && <span className="signature-resize" role="button" aria-label={t("Resize signature")}
          onPointerDown={(event) => { event.stopPropagation(); dragRef.current = { id: signature.id, mode: 'resize', startX: event.clientX, startY: event.clientY, placement: signature };
            event.currentTarget.parentElement?.setPointerCapture(event.pointerId); }} />}
      </div>)}
      {activeViewport && placingSignature && signatureCursor && (() => {
        const box = signatureBox(signatureCursor.x, signatureCursor.y);
        return <img className="signature-cursor" src={placingSignature.dataUrl} alt="" aria-hidden="true"
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }} />;
      })()}
      {signatureMenu && <div className="signature-context-menu" style={{ left: signatureMenu.x, top: signatureMenu.y }}>
        <button onClick={(event) => { event.stopPropagation(); onDeleteSignature(signatureMenu.id); setSignatureMenu(null); }}>{t("Delete signature")}</button>
      </div>}
    </div>
  </div>;
}
