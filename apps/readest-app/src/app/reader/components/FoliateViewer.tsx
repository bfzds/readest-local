import { getBookHashFromKey, makeBookKey } from '@/utils/bookKey';
import clsx from 'clsx';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { convertBlobUrlToDataUrl, BookDoc, getDirection } from '@/libs/document';
import { BOOK_IDS_SEPARATOR } from '@/services/constants';
import { BookConfig, PageInfo } from '@/types/book';
import { FoliateView, wrappedFoliateView } from '@/types/view';
import { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useMouseEvent, useTouchEvent, useOpenMediaEvent } from '../hooks/useIframeEvents';
import { useCapturedTurn, applyPageTurnAttributes } from '../hooks/useCapturedTurn';
import { useBrightnessGesture } from '../hooks/useBrightnessGesture';
import { registerBookmarkPullDoc } from '../utils/bookmarkPullGesture';
import BrightnessOverlay from './BrightnessOverlay';
import { usePagination, viewPagination } from '../hooks/usePagination';
import { useFoliateEvents } from '../hooks/useFoliateEvents';
import { useProgressAutoSave } from '../hooks/useProgressAutoSave';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { useAutoFocus } from '@/hooks/useAutoFocus';
import { useTranslation } from '@/hooks/useTranslation';
import {
  applyFixedlayoutStyles,
  applyImageStyle,
  applyNamespacedAttributes,
  applyScrollbarStyle,
  applyOrientationMedia,
  applyScrollModeClass,
  applyThemeModeClass,
  applyTranslationStyle,
  getStyles,
  getThemeCode,
  keepTextAlignment,
  transformStylesheet,
} from '@/utils/style';
import {
  applyScrollableStyle,
  applyTableTouchScroll,
  updateTableFit,
  SCROLL_WRAPPER_CLASS,
} from '@/utils/scrollable';
import { registerBookSelectionMenu, watchReaderSelectionMenu } from '../utils/androidSelectionMenu';
import { mountAdditionalFonts, mountCustomFont } from '@/styles/fonts';
import { layoutWarichu, relayoutWarichu } from '@/utils/warichu';
import { getBookDirFromLanguage, getBookDirFromWritingMode } from '@/utils/book';
import { getIndexFromCfi } from '@/utils/cfi';
import { useUICSS } from '@/hooks/useUICSS';
import { eventDispatcher } from '@/utils/event';
import {
  handleKeydown,
  handleKeyup,
  handleMousedown,
  handleMouseup,
  handleMousemove,
  handleAuxclick,
  handleClick,
  handleClickCapture,
  handleContextMenu,
  handleWheel,
  handleMouseDown,
  handleTouchStart,
  handleTouchMove,
  handleTouchEnd,
  handleTouchCancel,
} from '../utils/iframeEventHandlers';
import { applyReadingLayout } from '@/utils/config';
import { getDirFromUILanguage } from '@/utils/rtl';
import { TransformContext } from '@/services/transformers/types';
import { transformContent } from '@/services/transformService';
import { useBookCoverAutoSave } from '../hooks/useAutoSaveBookCover';
import { manageSyntaxHighlighting } from '@/utils/highlightjs';
import { getViewInsets, getOverlayTopInset } from '@/utils/insets';
import { collectDocumentImages, DocumentImage } from '../utils/documentImages';
import { footerReservesBand } from '../utils/footerBand';
import { showTransientSearchHighlight } from '../utils/searchHighlight';
import { handleA11yNavigation } from '@/utils/a11y';
import { isCJKLang } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { perfMark } from '@/utils/perf';
import { isFontType } from '@/utils/font';
import { getScrollGapAttr } from '@/utils/webtoon';
import { useMiddleClickAutoscroll } from '../hooks/useMiddleClickAutoscroll';
import { useAutoScroll } from '../hooks/useAutoScroll';
import { useAutoScrollSpeedGesture } from '../hooks/useAutoScrollSpeedGesture';
import { ParagraphControl } from './paragraph';
import AutoscrollIndicator from './AutoscrollIndicator';
import AutoScrollControl from './AutoScrollControl';
import AutoScrollSpeedOverlay from './AutoScrollSpeedOverlay';
import Spinner from '@/components/Spinner';
import { finishOpeningView } from '@/store/bookOpening';
import ImageViewer from './ImageViewer';
import TableViewer from './TableViewer';
import { getTTSMiniPlayerClearance } from '../utils/ttsMiniPlayerPosition';
import { EditorView } from '../editor/EditorView';
import { readZipEntries, rewriteEpub } from '../editor/epubWriter';
import { saveEditedEpub } from '../editor/saveEditedEpub';
import { subscribe as subscribeLan } from '@/services/lan/session';
import { compareReadingPositions, positionFromConfig } from '@/services/lan/position';
import { syncLanReadingPosition } from '@/services/lan/readerPosition';

declare global {
  interface Window {
    eval(script: string): void;
  }
}

/**
 * Whether a saved reading location can be placed inside the file currently
 * loaded. An EPUB CFI addresses the file's internal structure, so a re-imported
 * release of the same book (see `replaceBookVersion`) can leave the stored CFI
 * pointing at a spine item that no longer exists — `resolveCFI` then reports
 * index -1 and moving there would either throw or land on the wrong page.
 *
 * Only CFI-shaped locations are probed; anything else (an href, a PDF page
 * target) keeps the previous behavior of being handed straight to the view.
 */
export const isResolvableLocation = (view: FoliateView, location: string): boolean => {
  if (!/^\s*epubcfi\(/i.test(location)) return true;
  try {
    return view.resolveCFI(location).index >= 0;
  } catch {
    return false;
  }
};

/**
 * Fraction of the book the saved page progress corresponds to, clamped into
 * [0, 1]. Used to land near the previous position when the exact location no
 * longer resolves; page numbers themselves are not comparable across releases.
 */
export const getProgressFraction = (progress: BookConfig['progress']): number => {
  const [current, total] = progress ?? [];
  if (!current || !total || total <= 0) return 0;
  return Math.min(1, Math.max(0, current / total));
};

const isLandscapeBox = (el: Element) => {
  const { width, height } = el.getBoundingClientRect();
  return width > height;
};

const FoliateViewer: React.FC<{
  bookKey: string;
  bookDoc: BookDoc;
  config: BookConfig;
  gridInsets: Insets;
  contentInsets: Insets;
}> = ({ bookKey, bookDoc, config, gridInsets, contentInsets: insets }) => {
  const _ = useTranslation();
  const searchParams = useSearchParams();
  const { appService, envConfig } = useEnv();
  const androidMenu = appService?.appPlatform === 'tauri' && appService.osPlatform === 'android';
  useEffect(() => {
    return androidMenu ? watchReaderSelectionMenu(bookKey) : undefined;
  }, [androidMenu, bookKey]);
  const { themeCode, isDarkMode } = useThemeStore();
  const { settings } = useSettingsStore();
  const { loadFont, loadCustomFonts, getLoadedFonts, getAvailableFonts } = useCustomFontStore();
  // Per-field selectors — see store/readerProgressStore.ts header for the
  // "destructure-subscribes-the-whole-store" rationale.
  const getView = useReaderStore((s) => s.getView);
  const setFoliateView = useReaderStore((s) => s.setView);
  const setViewInited = useReaderStore((s) => s.setViewInited);
  const setProgress = useReaderStore((s) => s.setProgress);
  const setPreviewMode = useReaderStore((s) => s.setPreviewMode);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const setBookKeys = useReaderStore((s) => s.setBookKeys);
  const initViewState = useReaderStore((s) => s.initViewState);
  const clearViewState = useReaderStore((s) => s.clearViewState);
  const editing = useReaderStore((s) => s.viewStates[bookKey]?.editing ?? false);
  const setEditing = useReaderStore((s) => s.setEditing);
  const { setSideBarBookKey } = useSidebarStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const clearBookData = useBookDataStore((s) => s.clearBookData);
  const { applyBackgroundTexture } = useBackgroundTexture();
  const { registerBrightnessListeners, overlayVisible, overlayLevel } =
    useBrightnessGesture(bookKey);
  const bookData = getBookData(bookKey);
  const viewState = getViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);

  const viewRef = useRef<FoliateView | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isViewCreated = useRef(false);
  const readingBox = useRef<DOMRectReadOnly | null>(null);
  const doubleClickDisabled = useRef(!!viewSettings?.disableDoubleClick);
  const [toastMessage, setToastMessage] = useState('');
  const firstReadable = useRef(false);
  const markReadable = useCallback(() => {
    if (firstReadable.current) return;
    firstReadable.current = true;
    finishOpeningView(bookKey);
  }, [bookKey]);
  const [navigating, setNavigating] = useState(false);
  const navSpinnerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const librarySearchHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrollMargins, setScrollMargins] = useState({ top: 0, bottom: 0 });

  const autoScroll = useAutoScroll(bookKey, viewRef);
  const { registerSpeedListeners, overlayVisible: speedOverlayVisible } =
    useAutoScrollSpeedGesture(autoScroll);

  // A pending anti-flash timer must not fire setNavigating on an unmounted component.
  useEffect(() => {
    return () => {
      if (navSpinnerTimerRef.current) clearTimeout(navSpinnerTimerRef.current);
      if (librarySearchHighlightTimerRef.current) {
        clearTimeout(librarySearchHighlightTimerRef.current);
      }
    };
  }, []);

  useAutoFocus<HTMLDivElement>({ ref: containerRef });

  useEffect(() => {
    const timer = setTimeout(() => setToastMessage(''), 2000);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  useUICSS(bookKey);
  useProgressAutoSave(bookKey);
  useBookCoverAutoSave(bookKey);

  useEffect(() => {
    const book = bookData?.book;
    if (!book?.lanSource) return;
    let disposed = false;
    let inFlight = false;
    const sync = async () => {
      if (disposed || inFlight || document.visibilityState === 'hidden') return;
      const current = getConfig(bookKey);
      if (!current) return;
      inFlight = true;
      try {
        const next = await syncLanReadingPosition(book, current);
        if (disposed) return;
        const winner = positionFromConfig(next);
        if (compareReadingPositions(winner, positionFromConfig(current)) <= 0) return;
        setConfig(bookKey, {
          location: next.location,
          progress: next.progress,
          readingPositionUpdatedAt: next.readingPositionUpdatedAt,
          readingPositionDeviceId: next.readingPositionDeviceId,
          readingPositionTieBreaker: next.readingPositionTieBreaker,
        });
        if (next.location && next.location !== current.location) {
          await viewRef.current?.goTo(next.location);
        }
      } catch (error) {
        console.warn('Could not refresh the paired reading position:', error);
      } finally {
        inFlight = false;
      }
    };
    void sync();
    const unsubscribe = subscribeLan(() => void sync());
    const onVisible = () => void sync();
    const timer = setInterval(() => void sync(), 30_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      disposed = true;
      unsubscribe();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [bookData?.book, bookKey, getConfig, setConfig]);

  // Coalesce setProgress writes within a single animation frame.
  //
  // Why: foliate fires `relocate` multiple times during a swipe burst
  // (one per snap step / intermediate stabilize). Each call ends up in
  // `setProgress`, which writes to readerProgressStore + bookDataStore.
  // Even after we split progress into its own store, running the writes
  // back-to-back on the same frame is still wasted work — only the
  // last detail in the burst is what the user sees on screen.
  //
  // Earlier this used requestIdleCallback to defer the commit further,
  // but profiling on Android showed Fire Idle Callback ballooning to
  // 2.0+ seconds of total time per ~28 s session: rIC backed up under
  // sustained pressure and dumped the whole queue into the post-swipe
  // pause, producing exactly the "feels sluggish right after I let go"
  // jank we were trying to fix. rAF runs once per frame, gets scheduled
  // by the browser's normal vsync loop, and doesn't accumulate when
  // the page is busy — which is the behaviour we want here.
  const pendingRelocateRef = useRef<CustomEvent | null>(null);
  const relocateRafRef = useRef<number | null>(null);
  // The initial layout/restore can emit several relocates. They may update the
  // visible progress, but they are not user navigation and must not advance
  // the paired-device position timestamp.
  const suppressPositionTimestampRef = useRef(true);
  const cancelRelocateScheduled = useCallback(() => {
    const id = relocateRafRef.current;
    if (id == null) return;
    relocateRafRef.current = null;
    cancelAnimationFrame(id);
  }, []);
  const commitRelocate = useCallback(() => {
    relocateRafRef.current = null;
    const event = pendingRelocateRef.current;
    pendingRelocateRef.current = null;
    if (!event) return;
    const detail = event.detail;
    const atEnd = viewRef.current?.renderer.atEnd || false;
    const { current, next, total } = detail.location as PageInfo;
    const currentPage = atEnd && total > 0 ? total - 1 : current;
    const pageInfo = { current: currentPage, next, total };
    setProgress(
      bookKey,
      detail.cfi,
      detail.tocItem,
      detail.pageItem,
      detail.section,
      pageInfo,
      detail.time,
      detail.range,
      detail.fraction,
      suppressPositionTimestampRef.current ? undefined : detail.reason,
    );
  }, [bookKey, setProgress]);

  const progressRelocateHandler = (event: Event) => {
    // Always stash the latest detail; if another rAF is already pending
    // it'll pick this up and the intermediate states are skipped.
    pendingRelocateRef.current = event as CustomEvent;
    // requestAnimationFrame is paused while the WebView is backgrounded, so the
    // rAF-coalesced commit below would never run during background TTS - which
    // freezes book.progress (and readerProgressStore, and the home-screen
    // widget that reads them). Commit synchronously when hidden so progress
    // stays current. The page-follow relocate still fires; only the commit was
    // being deferred.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (relocateRafRef.current != null) {
        cancelAnimationFrame(relocateRafRef.current);
        relocateRafRef.current = null;
      }
      commitRelocate();
      return;
    }
    if (relocateRafRef.current != null) return;
    relocateRafRef.current = requestAnimationFrame(commitRelocate);
  };

  useEffect(() => {
    // On unmount: flush any pending commit synchronously before tearing
    // down — otherwise the last page-turn before the user closes the
    // book could be lost. Then cancel the scheduled handle to be safe
    // against double-fire.
    return () => {
      if (pendingRelocateRef.current) {
        try {
          commitRelocate();
        } catch {
          // Tearing down — last-effort save shouldn't crash the unmount
        }
      }
      cancelRelocateScheduled();
      pendingRelocateRef.current = null;
    };
  }, [cancelRelocateScheduled, commitRelocate]);

  const getDocTransformHandler = ({ width, height }: { width: number; height: number }) => {
    return (event: Event) => {
      const { detail } = event as CustomEvent;
      detail.data = Promise.resolve(detail.data)
        .then((data) => {
          const viewSettings = getViewSettings(bookKey);
          const bookData = getBookData(bookKey);
          if (viewSettings && detail.type === 'text/css')
            return transformStylesheet(
              data,
              width,
              height,
              viewSettings.vertical,
              bookData?.isFixedLayout,
            );
          const isHtml = detail.type === 'application/xhtml+xml' || detail.type === 'text/html';
          if (viewSettings && bookData && isHtml) {
            const ctx: TransformContext = {
              bookKey,
              viewSettings,
              width,
              height,
              isFixedLayout: bookData.isFixedLayout,
              primaryLanguage: bookData.book?.primaryLanguage,
              userLocale: getLocale(),
              content: data,
              sectionHref: detail.name,
              transformers: [
                'epubSwitch',
                'style',
                'punctuation',
                'footnote',
                'whitespace',
                'language',
                'sanitizer',
                'simplecc',
                'nbsp',
                'proofread',
                'warichu',
              ],
            };
            return Promise.resolve(transformContent(ctx));
          }
          return data;
        })
        .catch((e) => {
          console.error(new Error(`Failed to load ${detail.name}`, { cause: e }));
          return '';
        });
    };
  };

  const skipToReadingPosition = useCallback(() => {
    const view = getView(bookKey);
    const progress = getProgress(bookKey);
    if (view && progress) {
      view.renderer.scrollToAnchor?.(progress.range);
    }
  }, [getView, getProgress, bookKey]);

  const skipToNextSection = useCallback(() => {
    const view = getView(bookKey);
    const viewSettings = getViewSettings(bookKey);
    viewPagination(view, viewSettings, 'down', 'section');
  }, [bookKey]);

  const docLoadHandler = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    console.log('doc index loaded:', detail.index);
    if (detail.doc) {
      // Repair the parsed DOM before anything reads it: the renderer and the
      // fix-ups below both resolve styles off this document.
      applyNamespacedAttributes(detail.doc);
      const renderer = viewRef.current?.renderer;
      const writingDir = renderer?.setStyles && getDirection(detail.doc);
      const viewSettings = getViewSettings(bookKey)!;
      const bookData = getBookData(bookKey)!;

      const newVertical =
        writingDir?.vertical || viewSettings.writingMode.includes('vertical') || false;
      const newRtl =
        writingDir?.rtl ||
        getDirFromUILanguage() === 'rtl' ||
        viewSettings.writingMode.includes('rl') ||
        false;
      if (viewSettings.vertical !== newVertical || viewSettings.rtl !== newRtl) {
        viewSettings.vertical = newVertical;
        viewSettings.rtl = newRtl;
        setViewSettings(bookKey, { ...viewSettings });
      }

      if (!bookData?.isFixedLayout) {
        mountAdditionalFonts(detail.doc, isCJKLang(bookData.book?.primaryLanguage));
      }

      getLoadedFonts().forEach((font) => {
        mountCustomFont(detail.doc, font);
      });

      if (bookDoc.rendition?.layout === 'pre-paginated') {
        applyFixedlayoutStyles(detail.doc, viewSettings, undefined, bookData.book?.format);
        const themeCode = getThemeCode();
        if (bookData.book?.format === 'PDF' && themeCode && renderer) {
          renderer.pageColors = viewSettings.applyThemeToPDF
            ? {
                background: themeCode.bg,
                foreground: themeCode.fg,
              }
            : undefined;
        }
      }

      applyImageStyle(detail.doc);
      applyScrollableStyle(detail.doc);
      applyTableTouchScroll(detail.doc);
      applyThemeModeClass(detail.doc, isDarkMode);
      if (viewRef.current && !bookData?.isFixedLayout)
        applyOrientationMedia(detail.doc, isLandscapeBox(viewRef.current));
      applyScrollModeClass(detail.doc, viewSettings.scrolled || false);
      applyScrollbarStyle(document, viewSettings.hideScrollbar || false);
      keepTextAlignment(detail.doc);
      handleA11yNavigation(viewRef.current, detail.doc, {
        skipToLastPosCallback: skipToReadingPosition,
        skipToLastPosLabel: _('Skip to last reading position'),
        skipToNextSectionCallback: skipToNextSection,
        skipToNextSectionLabel: _('End of this section. Continue to the next.'),
      });

      // S-3：书内脚本不再执行——内容已在 sanitizer 剥离，这里不留任何
      // eval/执行路径（宿主 IPC 不向书内脚本开放）。

      // only call on load if we have highlighting turned on.
      if (viewSettings.codeHighlighting) {
        manageSyntaxHighlighting(detail.doc, viewSettings);
      }

      setTimeout(() => {
        const sectionIndex = detail.index;
        const booknotes = config.booknotes || [];
        booknotes
          .filter(
            (item) =>
              !item.deletedAt &&
              item.type === 'annotation' &&
              item.style &&
              getIndexFromCfi(item.cfi) === sectionIndex,
          )
          .map((annotation) => {
            try {
              viewRef.current?.addAnnotation(annotation);
            } catch (err) {
              console.warn('Failed to add annotation', { annotation, error: err });
            }
          });
      }, 100);

      if (!detail.doc.isEventListenersAdded) {
        // listened events in iframes are posted to the main window
        // and then used by useMouseEvent and useTouchEvent
        // and more gesture events can be detected in the iframeEventHandlers
        detail.doc.isEventListenersAdded = true;
        if (androidMenu) registerBookSelectionMenu(detail.doc, bookKey);
        detail.doc.addEventListener('keydown', handleKeydown.bind(null, bookKey));
        detail.doc.addEventListener('keyup', handleKeyup.bind(null, bookKey));
        detail.doc.addEventListener('mousedown', handleMousedown.bind(null, bookKey));
        detail.doc.addEventListener('mouseup', handleMouseup.bind(null, bookKey));
        detail.doc.addEventListener('mousemove', handleMousemove.bind(null, bookKey));
        detail.doc.addEventListener('auxclick', handleAuxclick.bind(null, bookKey));
        // contextmenu 不冒泡到父 window，必须在这里屏蔽浏览器默认菜单。
        detail.doc.addEventListener('contextmenu', handleContextMenu.bind(null, bookKey));
        detail.doc.addEventListener('click', handleClickCapture.bind(null, bookKey), {
          capture: true,
        });
        detail.doc.addEventListener(
          'click',
          handleClick.bind(null, bookKey, doubleClickDisabled, !!bookData?.isFixedLayout),
        );
        detail.doc.addEventListener('mousedown', handleMouseDown.bind(null, bookKey));
        detail.doc.addEventListener('wheel', handleWheel.bind(null, bookKey));
        detail.doc.addEventListener('touchstart', handleTouchStart.bind(null, bookKey));
        detail.doc.addEventListener('touchmove', handleTouchMove.bind(null, bookKey), {
          passive: false,
        });
        detail.doc.addEventListener('touchend', handleTouchEnd.bind(null, bookKey), {
          passive: false,
        });
        detail.doc.addEventListener('touchcancel', handleTouchCancel.bind(null, bookKey));
        registerBrightnessListeners(detail.doc);
        registerSpeedListeners(detail.doc);
        registerBookmarkPullDoc(bookKey, detail.doc);
      }
    }
  };

  const navigateStartHandler = useCallback(() => {
    if (!firstReadable.current) return;
    if (navSpinnerTimerRef.current) clearTimeout(navSpinnerTimerRef.current);
    // Delay so instant same-section jumps don't flash the spinner.
    navSpinnerTimerRef.current = setTimeout(() => setNavigating(true), 200);
  }, []);

  const navigateEndHandler = useCallback(() => {
    if (navSpinnerTimerRef.current) {
      clearTimeout(navSpinnerTimerRef.current);
      navSpinnerTimerRef.current = null;
    }
    setNavigating(false);
  }, []);

  const stabilizedHandler = useCallback(() => {
    perfMark('view', 'firstPaint');
    // Layout/relayout warichu after paginator has set column-width via columnize()
    const contents = viewRef.current?.renderer?.getContents?.() || [];
    if (contents.some(({ doc }) => doc)) markReadable();
    // Fixed-layout (pre-paginated) books have no reflow room; injecting ruby
    // would overflow their fixed boxes, so skip Word Lens glosses there.
    for (const { doc } of contents) {
      if (doc) {
        const hasPending = doc.querySelectorAll('.warichu-pending').length > 0;
        const hasExisting = doc.querySelectorAll('.warichu-head').length > 0;
        if (hasPending) {
          layoutWarichu(doc);
        } else if (hasExisting) {
          relayoutWarichu(doc);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const docRelocateHandler = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail.reason !== 'scroll' && detail.reason !== 'page') return;

    // First user-initiated navigation after a deep-link landing — promote
    // the preview into the real reading position. Subsequent progress writes
    // can flow normally.
    setPreviewMode(bookKey, false);
  };

  const { handlePageFlip } = usePagination(bookKey, viewRef, containerRef);
  const mouseHandlers = useMouseEvent(bookKey, handlePageFlip);
  const touchHandlers = useTouchEvent(bookKey);
  const autoscrollAnchor = useMiddleClickAutoscroll(bookKey, viewRef, containerRef);

  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  // The description of the image on screen, kept next to `selectedImage` so the
  // two can never drift apart (the pressed image may be missing from the list).
  const [selectedImageAlt, setSelectedImageAlt] = useState<string>('');
  const [selectedTableHtml, setSelectedTableHtml] = useState<string | null>(null);
  const [imageList, setImageList] = useState<DocumentImage[]>([]);
  const [currentImageIndex, setCurrentImageIndex] = useState<number>(0);

  const handleImagePress = useCallback(async (src: string) => {
    try {
      // Get all images from the current document
      const allImages = collectDocumentImages(
        viewRef.current?.renderer.getContents() ?? [],
        (index, range) => viewRef.current?.getCFI(index, range) || null,
      );

      // Find the index of the pressed image
      const index = allImages.findIndex((img) => img.src === src);

      setImageList(allImages);
      setCurrentImageIndex(index >= 0 ? index : 0);
      setSelectedImageAlt(index >= 0 ? allImages[index]!.alt : '');

      const dataUrl = await convertBlobUrlToDataUrl(src);
      setSelectedImage(dataUrl);
    } catch (error) {
      console.error('Failed to load image:', error);
    }
  }, []);

  const handleTablePress = useCallback((html: string) => {
    setSelectedTableHtml(html);
  }, []);

  const handlePreviousImage = useCallback(async () => {
    if (currentImageIndex > 0 && imageList.length > 0) {
      const newIndex = currentImageIndex - 1;
      setCurrentImageIndex(newIndex);
      try {
        const { src, cfi, alt } = imageList[newIndex]!;
        const dataUrl = await convertBlobUrlToDataUrl(src);
        setSelectedImage(dataUrl);
        setSelectedImageAlt(alt);
        if (cfi && viewRef.current) {
          viewRef.current?.goTo(cfi);
        }
      } catch (error) {
        console.error('Failed to load previous image:', error);
      }
    }
  }, [currentImageIndex, imageList]);

  const handleNextImage = useCallback(async () => {
    if (currentImageIndex < imageList.length - 1 && imageList.length > 0) {
      const newIndex = currentImageIndex + 1;
      setCurrentImageIndex(newIndex);
      try {
        const { src, cfi, alt } = imageList[newIndex]!;
        const dataUrl = await convertBlobUrlToDataUrl(src);
        setSelectedImage(dataUrl);
        setSelectedImageAlt(alt);
        if (cfi && viewRef.current) {
          viewRef.current?.goTo(cfi);
        }
      } catch (error) {
        console.error('Failed to load next image:', error);
      }
    }
  }, [currentImageIndex, imageList]);

  const handleCloseImage = useCallback(() => {
    setSelectedImage(null);
    setSelectedImageAlt('');
    setImageList([]);
    setCurrentImageIndex(0);
  }, []);

  useOpenMediaEvent(bookKey, handleImagePress, handleTablePress);

  useCapturedTurn(bookKey, viewRef);

  useFoliateEvents(viewRef.current, {
    onLoad: docLoadHandler,
    onStabilized: stabilizedHandler,
    onRelocate: progressRelocateHandler,
    onRendererRelocate: docRelocateHandler,
    onNavigateStart: navigateStartHandler,
    onNavigateEnd: navigateEndHandler,
  });

  useEffect(() => {
    if (isViewCreated.current) return;
    isViewCreated.current = true;

    let cleanupViewListeners: (() => void) | null = null;
    const openBook = async () => {
      suppressPositionTimestampRef.current = true;
      const t0 = perfMark('view', 'start');
      console.log('Opening book', bookKey);
      await import('foliate-js/view.js');
      const view = wrappedFoliateView(document.createElement('foliate-view') as FoliateView);
      view.id = `foliate-view-${bookKey}`;
      containerRef.current?.appendChild(view);

      const viewSettings = getViewSettings(bookKey)!;
      const writingMode = viewSettings.writingMode;
      if (writingMode) {
        const settingsDir = getBookDirFromWritingMode(writingMode);
        const languageDir = getBookDirFromLanguage(bookDoc.metadata.language);
        if (settingsDir !== 'auto') {
          bookDoc.dir = settingsDir;
        } else if (languageDir !== 'auto') {
          bookDoc.dir = languageDir;
        }
      }

      if (bookDoc.rendition?.layout === 'pre-paginated' && bookDoc.sections) {
        bookDoc.rendition.spread = viewSettings.spreadMode;
        const coverSide = bookDoc.dir === 'rtl' ? 'right' : 'left';
        bookDoc.sections[0]!.pageSpread = viewSettings.keepCoverSpread ? '' : coverSide;
      }

      await view.open(bookDoc);
      perfMark('view', 'open', t0);
      // make sure we can listen renderer events after opening book
      viewRef.current = view;
      setFoliateView(bookKey, view);

      const { book } = view;

      // P-7：具名 handler + cleanup，重复打开同书不再累积 transformTarget 监听。
      const onTransformLoad = async (event: Event) => {
        const { detail } = event as CustomEvent<{
          isScript: boolean;
          type: string;
          href: string;
          url?: string;
          allow?: boolean;
        }>;
        if (detail.isScript) {
          // S-3：书内 <script src> 请求一律不允许加载，阻断外部脚本文件进入 iframe。
          detail.allow = false;
        }
        if (isFontType(detail.type) && detail.href?.startsWith('fonts/')) {
          const fontFileName = detail.href.split('/').pop()?.toLowerCase();
          getAvailableFonts().forEach(async (font) => {
            const customFontFileName = font.path.split('/').pop()?.toLowerCase();
            if (fontFileName && fontFileName === customFontFileName) {
              if (!font.loaded) {
                const loadedFont = await loadFont(envConfig, font.id);
                font.blobUrl = loadedFont?.blobUrl;
              }
              if (font.blobUrl) {
                detail.url = font.blobUrl;
              }
            }
          });
        }
      };
      const viewWidth = window.innerWidth;
      const viewHeight = window.innerHeight;
      const width = viewWidth - insets.left - insets.right;
      const height = viewHeight - insets.top - insets.bottom;
      const onTransformData = getDocTransformHandler({ width, height });
      const transformTarget = book.transformTarget;
      transformTarget?.addEventListener('load', onTransformLoad);
      transformTarget?.addEventListener('data', onTransformData);
      let landscape = isLandscapeBox(view);
      let fitFrame = 0;
      const orientationObserver = new ResizeObserver(([entry]) => {
        const settings = getViewSettings(bookKey);
        if (entry && settings) {
          readingBox.current = entry.contentRect;
          applyReadingLayout(view.renderer, settings, entry.contentRect);
        }
        const next = isLandscapeBox(view);
        if (next !== landscape) {
          landscape = next;
          for (const { doc } of view.renderer.getContents()) applyOrientationMedia(doc, landscape);
        }
        cancelAnimationFrame(fitFrame);
        fitFrame = requestAnimationFrame(() => {
          for (const { doc } of view.renderer.getContents()) {
            doc.querySelectorAll<HTMLElement>(`.${SCROLL_WRAPPER_CLASS}`).forEach((wrapper) => {
              if (wrapper.clientWidth) updateTableFit(wrapper);
            });
          }
        });
      });
      if (!bookData?.isFixedLayout && bookDoc.rendition?.layout !== 'pre-paginated') {
        orientationObserver.observe(view);
      }
      cleanupViewListeners = () => {
        orientationObserver.disconnect();
        cancelAnimationFrame(fitFrame);
        transformTarget?.removeEventListener('load', onTransformLoad);
        transformTarget?.removeEventListener('data', onTransformData);
      };
      view.renderer.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      applyTranslationStyle(viewSettings);

      doubleClickDisabled.current = viewSettings.disableDoubleClick!;
      const animated = viewSettings.animated!;
      const maxBlockSize = viewSettings.maxBlockSize!;
      if (animated) {
        view.renderer.setAttribute('animated', '');
      } else {
        view.renderer.removeAttribute('animated');
      }
      // Arms the foliate CursorAutohider — goes on the view element itself,
      // not the renderer, and is re-checked on every mousemove so the
      // ControlPanel toggle takes effect without recreating the view.
      view.toggleAttribute(
        'autohide-cursor',
        !!useSettingsStore.getState().settings.autohideCursor,
      );
      applyPageTurnAttributes(view, viewSettings, bookDoc.rendition?.layout === 'pre-paginated');
      if (bookDoc?.rendition?.layout === 'pre-paginated') {
        view.renderer.setAttribute('zoom', viewSettings.zoomMode);
        view.renderer.setAttribute('spread', viewSettings.spreadMode);
        view.renderer.setAttribute('scale-factor', viewSettings.zoomLevel);
        view.renderer.setAttribute('scroll-gap', getScrollGapAttr(viewSettings.webtoonMode));
        view.renderer.toggleAttribute('lock-pan-x', !!viewSettings.lockHorizontalPan);
      } else {
        applyReadingLayout(view.renderer, viewSettings, view.getBoundingClientRect());
        view.renderer.setAttribute('max-block-size', `${maxBlockSize}px`);
      }
      applyMarginAndGap();

      // If the URL carries ?cfi=... (e.g. opened from a deep link / annotation
      // export link), use it as the initial location instead of the saved one.
      // Only applies to the primary book (first id in the route's `ids`).
      const cfiParam = searchParams?.get('cfi');
      const idsParam =
        searchParams?.get('ids') ?? window.location.pathname.split('/reader/')[1] ?? '';
      const primaryId = idsParam.split(BOOK_IDS_SEPARATOR).filter(Boolean)[0];
      const thisId = getBookHashFromKey(bookKey);
      const overrideLocation = cfiParam && primaryId === thisId ? cfiParam : null;

      // Land on the proportion of the book the saved page progress points at.
      // The last resort when the SAVED location cannot be used: without it a
      // reader whose CFI went stale (re-imported release, see
      // replaceBookVersion) would open on page one with no hint that the
      // position was lost.
      const goToProgressFraction = async () => {
        await view.goToFraction(getProgressFraction(config.progress));
      };

      if (overrideLocation) {
        // A deep link (?cfi=..., e.g. an exported annotation link) asks for one
        // specific spot. It must never quietly become "wherever I left off" —
        // that reads as the app ignoring the link, and the view is in preview
        // mode, so nothing would correct it. Unresolvable links land on the text
        // start, as they did before the saved-location fallback existed.
        try {
          await view.init({ lastLocation: overrideLocation });
        } catch (error) {
          console.warn('Could not open the linked location, showing the text start', error);
          await view.goToFraction(0);
        }
      } else if (config.location && isResolvableLocation(view, config.location)) {
        try {
          await view.init({ lastLocation: config.location });
        } catch (error) {
          // init() awaits renderer.goTo() with no try/catch of its own, so a CFI
          // that resolves to a spine item but not to a range inside it surfaces
          // here as a rejection. Fall back rather than leave the reader blank.
          console.warn('Failed to restore the saved reading position, using progress', error);
          await goToProgressFraction();
        }
      } else if (config.location) {
        // The saved location cannot be placed in THIS file — the usual cause is
        // a re-imported release whose internal structure changed (see
        // replaceBookVersion). Land on the equivalent fraction of the book
        // instead of the first page.
        await goToProgressFraction();
      } else {
        await view.goToFraction(0);
      }
      perfMark('view', 'init', t0);
      // A cached chapter can finish before React subscribes to stabilized.
      // Fixed layout resolves its initial navigation after inserting the target page.
      if (
        bookDoc.rendition?.layout === 'pre-paginated' ||
        view.renderer.getContents().some(({ doc }) => doc)
      ) {
        markReadable();
      }
      setViewInited(bookKey, true);
      requestAnimationFrame(() => {
        suppressPositionTimestampRef.current = false;
      });

      // The reader is showing a deep-link target, not the user's actual reading
      // position. Mark the view as a preview so progress writers (auto-save,
      // cloud sync, kosync) skip until the user takes a reading action. The
      // flag clears on the first user-initiated relocate (page / scroll) in
      // docRelocateHandler below.
      if (overrideLocation) {
        setPreviewMode(bookKey, true);
      }
      if (overrideLocation && searchParams?.get('highlight') === 'search') {
        librarySearchHighlightTimerRef.current = await showTransientSearchHighlight(
          view,
          overrideLocation,
        );
      }
    };

    void openBook().catch((error) => {
      finishOpeningView(bookKey);
      if (!containerRef.current) return;
      console.warn('Could not render book', error);
      eventDispatcher.dispatch('toast', { message: _('Unable to open book'), type: 'error' });
    });
    return () => {
      suppressPositionTimestampRef.current = true;
      cleanupViewListeners?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyMarginAndGap = () => {
    // Invoked from effects/observers that can fire after the book is torn down,
    // when getViewSettings(bookKey) returns null. The `!` assertion hid that, so
    // the reads below (getViewInsets, viewSettings.showHeader) crashed on null
    // (READEST-2V). Bail: there is no view left to lay out.
    const viewSettings = getViewSettings(bookKey);
    if (!viewSettings) return;
    const viewState = getViewState(bookKey);
    const bookData = getBookData(bookKey);
    const viewInsets = getViewInsets(viewSettings);
    const showDoubleBorder = viewSettings.vertical && viewSettings.doubleBorder;
    const showDoubleBorderHeader = showDoubleBorder && viewSettings.showHeader;
    const showDoubleBorderFooter = showDoubleBorder && viewSettings.showFooter;
    const showTopHeader = viewSettings.showHeader && !viewSettings.vertical;
    // The bottom band is reserved whenever the footer renders content, and in
    // scrolled mode whenever the footer is on so the section title never runs
    // under the text; see footerReservesBand. Otherwise the empty reservation
    // shows as a full-width blank bar that steals space from the book text.
    const showBottomFooter = footerReservesBand(viewSettings) && !viewSettings.vertical;
    const moreTopInset = showTopHeader ? Math.max(0, 16 - insets.top) : 0;
    // Only the persistent 'minimal' card reserves a band; the 'full' one
    // auto-hides with the toolbar and overlaps instead (#5310).
    const miniPlayerClearance = viewState?.ttsEnabled
      ? getTTSMiniPlayerClearance(viewSettings, gridInsets.bottom * 0.33)
      : 0;
    const moreBottomInset = showBottomFooter
      ? Math.max(0, Math.max(miniPlayerClearance, 16) - insets.bottom)
      : Math.max(0, miniPlayerClearance);
    const moreRightInset = showDoubleBorderHeader ? 32 : 0;
    const moreLeftInset = showDoubleBorderFooter ? 32 : 0;
    const topMargin = (showTopHeader ? insets.top : viewInsets.top) + moreTopInset;
    const rightMargin = insets.right + moreRightInset;
    const bottomMargin = (showBottomFooter ? insets.bottom : viewInsets.bottom) + moreBottomInset;
    const leftMargin = insets.left + moreLeftInset;
    viewRef.current?.renderer.setAttribute('margin-top', `${topMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-right', `${rightMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-bottom', `${bottomMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-left', `${leftMargin}px`);

    if (viewSettings.scrolled) {
      const headerVisible = showTopHeader;
      const footerVisible = showBottomFooter;
      const safeBottomPadding = appService?.hasSafeAreaInset ? gridInsets.bottom * 0.33 : 0;
      const footerBarHeight = safeBottomPadding + viewSettings.marginBottomPx;
      // topMargin, not the raw margin sum: it carries the 16px moreTopInset
      // floor, so a negative top margin keeps the scroll viewport glued to the
      // lifted header band instead of running under it (#5303).
      const scrollTop = headerVisible ? topMargin : 0;
      const scrollBottom = footerVisible
        ? Math.max(footerBarHeight, miniPlayerClearance)
        : miniPlayerClearance;
      setScrollMargins({ top: bookData?.isFixedLayout ? 0 : scrollTop, bottom: scrollBottom });
    } else {
      setScrollMargins({ top: 0, bottom: 0 });
    }
    // The header bar is hover-revealed and opaque while shown, and with the
    // in-flow page header off scrollMargins.top reserves nothing under it —
    // so an element-level jump (CFI/Range anchor) pins the target under the
    // bar. Let the renderer push just those jumps down by the bar's height
    // instead of reserving the space while reading (which would blank 44px).
    viewRef.current?.renderer.setAttribute(
      'overlay-top-inset',
      `${getOverlayTopInset(viewSettings)}px`,
    );
    viewRef.current?.renderer.setAttribute('gap', `${viewSettings.gapPercent}%`);
    viewRef.current?.renderer.setAttribute(
      'scroll-direction',
      viewSettings.scrolledDirection === 'horizontal' ? 'horizontal' : 'vertical',
    );
    if (viewSettings.scrolled) {
      viewRef.current?.renderer.setAttribute('flow', 'scrolled');
      if (viewSettings.noContinuousScroll) {
        viewRef.current?.renderer.setAttribute('no-continuous-scroll', '');
      } else {
        viewRef.current?.renderer.removeAttribute('no-continuous-scroll');
      }
    }
  };

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer) {
      const renderer = viewRef.current.renderer;
      const viewSettings = getViewSettings(bookKey)!;
      viewRef.current.renderer.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      const docs = viewRef.current.renderer.getContents();
      docs.forEach(({ doc }) => {
        if (bookDoc.rendition?.layout === 'pre-paginated') {
          applyFixedlayoutStyles(doc, viewSettings, undefined, bookData?.book?.format);
        }
        applyThemeModeClass(doc, isDarkMode);
        applyScrollModeClass(doc, viewSettings.scrolled || false);
        applyScrollbarStyle(document, viewSettings.hideScrollbar || false);
      });

      if (bookData?.book?.format === 'PDF' && themeCode && renderer) {
        renderer.pageColors = viewSettings.applyThemeToPDF
          ? {
              background: themeCode.bg,
              foreground: themeCode.fg,
            }
          : undefined;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    themeCode,
    isDarkMode,
    viewSettings?.scrolled,
    viewSettings?.overrideColor,
    viewSettings?.invertImgColorInDark,
    viewSettings?.applyThemeToPDF,
    viewSettings?.contrast,
    viewSettings?.hideScrollbar,
  ]);

  // Settings can be mutated in place. Reuse the measured cell on store updates;
  // changing an unchanged renderer attribute would trigger another pagination.
  useEffect(() => {
    if (bookDoc.rendition?.layout === 'pre-paginated') return;
    const updateLayout = () => {
      const settings = getViewSettings(bookKey);
      const view = viewRef.current;
      if (settings && view?.renderer && !view.isFixedLayout) {
        applyReadingLayout(
          view.renderer,
          settings,
          readingBox.current ?? view.getBoundingClientRect(),
        );
      }
    };
    return useReaderStore.subscribe((state, prev) => {
      if (state.viewStates[bookKey] !== prev.viewStates[bookKey]) updateLayout();
    });
  }, [bookKey, bookDoc.rendition?.layout, getViewSettings]);

  useEffect(() => {
    const mountCustomFonts = async () => {
      await loadCustomFonts(envConfig);
      getLoadedFonts().forEach((font) => {
        mountCustomFont(document, font);
        const docs = viewRef.current?.renderer.getContents();
        docs?.forEach(({ doc }) => mountCustomFont(doc, font));
      });
    };
    if (settings.customFonts) {
      mountCustomFonts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.customFonts, envConfig]);

  useEffect(() => {
    if (!viewSettings) return;
    applyBackgroundTexture(envConfig, viewSettings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewSettings?.backgroundTextureId,
    viewSettings?.backgroundOpacity,
    viewSettings?.backgroundSize,
    applyBackgroundTexture,
  ]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer) {
      doubleClickDisabled.current = !!viewSettings?.disableDoubleClick;
    }
  }, [viewSettings?.disableDoubleClick]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer && viewSettings) {
      applyMarginAndGap();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    insets.top,
    insets.right,
    insets.bottom,
    insets.left,
    viewSettings?.doubleBorder,
    viewSettings?.showHeader,
    viewSettings?.showFooter,
    viewSettings?.scrolled,
    viewSettings?.noContinuousScroll,
    // `vertical` is synced asynchronously from the loaded document (the load
    // callback mutates + re-persists viewSettings). Content detection for a
    // vertical book flips it to true *after* the first applyMarginAndGap, so
    // the effect must re-run or the stale overlay-top-inset (44px, meant for
    // horizontal books) survives the whole first session — and on a vertical
    // book that inset slides element-level jumps sideways along the scroll axis.
    viewSettings?.vertical,
    viewState?.ttsEnabled,
    // Switching Player Style changes whether a band is reserved at all.
    viewSettings?.ttsPlayerStyle,
    // footerReservesBand inputs: the band must collapse/return live when the
    // user flips these settings.
    viewSettings?.showRemainingTime,
    viewSettings?.showRemainingPages,
    viewSettings?.showProgressInfo,
    viewSettings?.showCurrentTime,
    viewSettings?.showCurrentBatteryStatus,
  ]);

  const handleSaveEdited = useCallback(
    async (html: string) => {
      const currentBook = bookData?.book;
      if (!appService || !currentBook || currentBook.format !== 'EPUB') return;
      const { file } = await appService.loadBookContent(currentBook);
      const entries = await readZipEntries(file);
      const sectionIndex = viewRef.current?.renderer.primaryIndex ?? 0;
      const sectionId = bookData?.bookDoc?.sections[sectionIndex]?.id;
      if (!sectionId) throw new Error('Section not found');
      const newEpub = await rewriteEpub(entries, sectionId, new TextEncoder().encode(html));
      const { book: savedBook } = await saveEditedEpub({
        appService,
        envConfig,
        book: currentBook,
        newEpub,
      });
      setEditing(bookKey, false);
      const newBookKey = makeBookKey(savedBook.hash);
      const nextKeys = useReaderStore
        .getState()
        .bookKeys.map((key) => (key === bookKey ? newBookKey : key));
      setBookKeys(nextKeys);
      setSideBarBookKey(newBookKey);
      // 旧版本已从书库移除且目录被删，丢弃其在内存中的视图状态与 bookData，
      // 避免残留的旧版本被引用或重新打开。
      clearViewState(bookKey);
      clearBookData(bookKey);
      void initViewState(envConfig, savedBook.hash, newBookKey, true);
    },
    [
      appService,
      bookData,
      bookKey,
      clearBookData,
      clearViewState,
      envConfig,
      initViewState,
      setBookKeys,
      setEditing,
      setSideBarBookKey,
    ],
  );

  return (
    <>
      {selectedImage && (
        <ImageViewer
          gridInsets={gridInsets}
          src={selectedImage}
          caption={selectedImageAlt}
          onClose={handleCloseImage}
          onPrevious={currentImageIndex > 0 ? handlePreviousImage : undefined}
          onNext={currentImageIndex < imageList.length - 1 ? handleNextImage : undefined}
        />
      )}
      {selectedTableHtml && (
        <TableViewer
          gridInsets={gridInsets}
          html={selectedTableHtml}
          onClose={() => setSelectedTableHtml(null)}
        />
      )}
      <div
        ref={containerRef}
        role='main'
        aria-label={_('Book Content')}
        className={clsx(
          'foliate-viewer absolute h-[100%] w-[100%] focus:outline-none',
          viewState?.loading && 'bg-base-100',
        )}
        style={{
          paddingTop: scrollMargins.top,
          paddingBottom: scrollMargins.bottom,
        }}
        {...mouseHandlers}
        {...touchHandlers}
      />
      {editing && bookData?.bookDoc && (
        <EditorView
          bookDoc={bookData.bookDoc}
          sectionIndex={viewRef.current?.renderer.primaryIndex ?? 0}
          onSave={handleSaveEdited}
          onCancel={() => setEditing(bookKey, false)}
        />
      )}
      {autoscrollAnchor && <AutoscrollIndicator anchor={autoscrollAnchor} />}
      {autoScroll.active && (
        <AutoScrollControl
          bookKey={bookKey}
          paused={autoScroll.paused}
          speed={autoScroll.speed}
          onTogglePause={autoScroll.togglePause}
          onAdjustSpeed={autoScroll.adjustSpeed}
          onStop={autoScroll.stop}
          gridInsets={gridInsets}
        />
      )}
      <BrightnessOverlay visible={overlayVisible} level={overlayLevel} />
      {autoScroll.active && (
        <AutoScrollSpeedOverlay visible={speedOverlayVisible} speed={autoScroll.speed} />
      )}
      <ParagraphControl bookKey={bookKey} viewRef={viewRef} gridInsets={gridInsets} />
      {firstReadable.current && (navigating || viewState?.loading) && (
        <div className='absolute left-0 top-0 z-10 flex h-full w-full items-center justify-center'>
          <Spinner loading={true} />
        </div>
      )}
    </>
  );
};

export default FoliateViewer;
