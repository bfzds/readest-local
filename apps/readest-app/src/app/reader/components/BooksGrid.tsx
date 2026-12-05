import clsx from 'clsx';
import { useAndroidBack } from '@/hooks/useAndroidBack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { tauriSetWindowTitle } from '@/utils/window';
import { useContentInsets } from '../hooks/useContentInsets';
import SearchResultsNav from './sidebar/SearchResultsNav';
import BooknotesNav from './sidebar/BooknotesNav';
import FoliateViewer from './FoliateViewer';
import SectionInfo from './SectionInfo';
import HeaderBar from './HeaderBar';
import PageNavigationButtons from './PageNavigationButtons';
import LibraryFloatingButton from './LibraryFloatingButton';
import ReaderNavFloatingButtons from './ReaderNavFloatingButtons';
import TOCFloatingButton from './TOCFloatingButton';
import SearchFloatingButton from './SearchFloatingButton';
import FloatingSpeakButton from './FloatingSpeakButton';
import FooterBar from './footerbar/FooterBar';
import PageJumpInput from './footerbar/PageJumpInput';
import ProgressBar from './ProgressBar';
import BookmarkPullDown from './BookmarkPullDown';
import Annotator from './annotator/Annotator';
import FootnotePopup from './FootnotePopup';
import HintInfo from './HintInfo';
import ReadingRuler from './ReadingRuler';
import DoubleBorder from './DoubleBorder';
import ReadingStatsTracker from './ReadingStatsTracker';

interface BooksGridProps {
  bookKey: string;
  onCloseBook: (bookKey: string) => void;
  onGoToLibrary: () => void;
}

/**
 * Per-book cell rendered inside the parent grid.
 *
 * Why this is its own component:
 *   - Previously BooksGrid subscribed to the *entire* `progresses` map
 *     and rendered every book inline. The map changes on every page
 *     turn, so the whole `bookKeys.map(...)` body re-ran for every
 *     swipe and every grandchild had to be re-reconciled.
 *   - On top of that, inset-related objects (`gridInsets`,
 *     `contentInsets`) were rebuilt every render and threaded into
 *     7+ children as props. React saw a fresh reference every time,
 *     so even unchanged children couldn't bail out — the commit
 *     traversal (the `up` / `ud` / `iv` recursion in the React
 *     reconciler) ran through the entire BooksGrid subtree per turn
 *     and accounted for 27% main-thread time in the Bottom-Up profile
 *     ("Animation Frame Fired" 2.6 s / 27 %).
 *
 * What this fixes:
 *   - Each BookCell subscribes only to its own book's progress via
 *     `useBookProgress(bookKey)`. A page turn re-renders one BookCell,
 *     not the entire grid.
 *   - `gridInsets` and `contentInsets` are memoized off their numeric
 *     inputs so children get stable prop references across renders.
 *   - The dropdown handler is built via useCallback so HeaderBar's
 *     props object stays stable.
 *   - The component is wrapped in React.memo at export so the parent
 *     can re-render (e.g. when bookKeys changes) without forcing this
 *     cell to.
 */
interface BookCellProps {
  bookKey: string;
  index: number;
  gridInsets: Insets;
  screenInsets: Insets;
  appServiceHasRoundedWindow: boolean;
  isHoveredAnim: boolean;
  hoveredBookKey: string | null;
  isDropdownOpen: boolean;
  setDropdownOpenForBook: (bookKey: string, isOpen: boolean) => void;
  onCloseBook: (bookKey: string) => void;
  onGoToLibrary: () => void;
}

export const BookCellInner: React.FC<BookCellProps> = ({
  bookKey,
  index,
  gridInsets,
  screenInsets,
  appServiceHasRoundedWindow,
  isHoveredAnim,
  hoveredBookKey,
  isDropdownOpen,
  setDropdownOpenForBook,
  onCloseBook,
  onGoToLibrary,
}) => {
  // Per-field selectors — see store/readerProgressStore.ts header for the
  // "destructure-subscribes-the-whole-store" rationale.
  const getConfig = useBookDataStore((s) => s.getConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);

  // Per-cell reactive subscriptions. This cell re-renders when THIS book's
  // progress changes (page turns) OR its view state changes. Both are
  // needed: viewState carries `viewSettings` and `ribbonVisible`, which
  // gate the chrome this cell mounts (Show Header / Show Footer, Double
  // Border, bookmark Ribbon). Those settings save with applyStyles=false
  // and the ribbon toggle writes no progress, so without a viewState
  // subscription the toggles wouldn't take effect until the next page turn.
  //
  // Subscribing to the per-book slice is safe now that progress lives in
  // its own store: `viewStates[key]` only bumps on low-frequency events
  // (settings toggles, ribbon, init, sync), never on the per-swipe
  // relocate path — so this does NOT reintroduce the commit storm the
  // progress-store split removed.
  const progress = useBookProgress(bookKey);
  const viewState = useReaderStore((s) => s.viewStates[bookKey]);
  const viewSettings = viewState?.viewSettings ?? null;
  const _ = useTranslation();

  // config / bookData are read imperatively: their relevant fields are
  // written alongside progress (setProgress / saveConfig), so the
  // subscriptions above already drive the re-render that picks them up.
  const bookData = getBookData(bookKey);
  const config = getConfig(bookKey);
  const { book, bookDoc } = bookData || {};

  // viewInsets/contentInsets stay stable while the user is just turning pages
  // (margins are unchanged) but update when a margin setting changes — even
  // though saveViewSettings mutates viewSettings in place (#4898).
  const { viewInsets, contentInsets } = useContentInsets(viewSettings, gridInsets);

  // The page content (viewer + its header/footer chrome) that the pull-down
  // bookmark gesture slides as one block.
  const slideRef = useRef<HTMLDivElement | null>(null);

  // Stable callback so HeaderBar doesn't see a new prop reference per
  // BooksGrid render.
  const onDropdownOpenChange = useCallback(
    (isOpen: boolean) => setDropdownOpenForBook(bookKey, isOpen),
    [bookKey, setDropdownOpenForBook],
  );

  // Ctrl+G popup (Jump to Location): the only precise page-jump entry on
  // desktop after the hover toolbar was removed. Toggle via the shortcut
  // event; closes on commit/Escape/backdrop click (PageJumpInput onEditEnd).
  const [pageJumpOpen, setPageJumpOpen] = useState(false);
  useAndroidBack(() => setPageJumpOpen(false), pageJumpOpen);
  useEffect(() => {
    const togglePageJump = (event: CustomEvent) => {
      if (event.detail?.bookKey === bookKey) setPageJumpOpen((open) => !open);
    };
    eventDispatcher.on('toggle-page-jump', togglePageJump);
    return () => {
      eventDispatcher.off('toggle-page-jump', togglePageJump);
    };
  }, [bookKey]);

  if (!book || !config || !bookDoc || !viewSettings || !viewState) return null;

  const { section, pageinfo, sectionLabel } = progress || {};
  const viewerKey = viewState.viewerKey;
  const horizontalGapPercent = viewSettings.gapPercent;
  const showHeader = viewSettings.showHeader;
  const showFooter = viewSettings.showFooter;

  return (
    <div
      id={`gridcell-${bookKey}`}
      // Layered page turns (slide/curl) snapshot this element, so the page
      // header and footer rendered as siblings of the viewer turn with the
      // page in both layers.
      data-view-transition-root=''
      className={clsx(
        'relative h-full w-full overflow-hidden',
        appServiceHasRoundedWindow && 'rounded-window',
      )}
    >
      <HeaderBar
        bookKey={bookKey}
        gridInsets={gridInsets}
        screenInsets={screenInsets}
        bookTitle={book.title}
        isTopLeft={index === 0}
        isHoveredAnim={isHoveredAnim}
        onCloseBook={onCloseBook}
        onGoToLibrary={onGoToLibrary}
        onDropdownOpenChange={onDropdownOpenChange}
      />
      {/*
        bg-base-100: while the pull-down bookmark gesture translates this
        wrapper, the transform makes it a stacking context, which isolates the
        texture's mix-blend-mode (.foliate-viewer::before) from any backdrop
        outside it — the page visibly brightens for the duration of the drag.
        An opaque background inside the wrapper keeps the blend backdrop with
        the transformed group, so the drag is luminance-invariant.
      */}
      <div ref={slideRef} className='bg-base-100 absolute inset-0'>
        <FoliateViewer
          key={viewerKey}
          bookKey={bookKey}
          bookDoc={bookDoc}
          config={config}
          gridInsets={gridInsets}
          contentInsets={contentInsets}
        />
        {viewSettings.vertical && viewSettings.scrolled && (
          <>
            {(showFooter || viewSettings.doubleBorder) && (
              <div
                className='bg-base-100 absolute left-0 top-0 h-full'
                style={{
                  width: `calc(${contentInsets.left + (viewSettings.doubleBorder ? 32 : 0)}px)`,
                  height: `calc(100%)`,
                }}
              />
            )}
            {(showHeader || viewSettings.doubleBorder) && (
              <div
                className='bg-base-100 absolute right-0 top-0 h-full'
                style={{
                  width: `calc(${contentInsets.right + (viewSettings.doubleBorder ? 32 : 0)}px)`,
                  height: `calc(100%)`,
                }}
              />
            )}
          </>
        )}
        {viewSettings.vertical && viewSettings.doubleBorder && (
          <DoubleBorder
            showHeader={showHeader}
            showFooter={showFooter}
            borderColor={viewSettings.borderColor}
            horizontalGap={horizontalGapPercent}
            insets={viewInsets}
          />
        )}
        {showHeader && (
          <SectionInfo
            bookKey={bookKey}
            section={sectionLabel}
            showDoubleBorder={viewSettings.vertical && viewSettings.doubleBorder}
            isScrolled={viewSettings.scrolled}
            isVertical={viewSettings.vertical}
            isEink={viewSettings.isEink}
            horizontalGap={horizontalGapPercent}
            contentInsets={contentInsets}
            gridInsets={gridInsets}
          />
        )}
        <HintInfo
          bookKey={bookKey}
          showDoubleBorder={viewSettings.vertical && viewSettings.doubleBorder}
          isScrolled={viewSettings.scrolled}
          isVertical={viewSettings.vertical}
          isEink={viewSettings.isEink}
          horizontalGap={horizontalGapPercent}
          contentInsets={contentInsets}
          gridInsets={gridInsets}
        />
        {viewSettings.readingRulerEnabled && viewState?.inited && (
          <ReadingRuler
            bookKey={bookKey}
            isVertical={viewSettings.vertical}
            rtl={viewSettings.rtl}
            lines={viewSettings.readingRulerLines}
            position={viewSettings.readingRulerPosition}
            opacity={viewSettings.readingRulerOpacity}
            color={viewSettings.readingRulerColor}
            bookFormat={book.format}
            viewSettings={viewSettings}
            gridInsets={gridInsets}
          />
        )}
        {showFooter && (
          <ProgressBar
            bookKey={bookKey}
            horizontalGap={horizontalGapPercent}
            contentInsets={contentInsets}
            gridInsets={gridInsets}
          />
        )}
      </div>
      <BookmarkPullDown bookKey={bookKey} ribbonHidden={!!hoveredBookKey} slideRef={slideRef} />
      <PageNavigationButtons bookKey={bookKey} isDropdownOpen={isDropdownOpen} />
      <ReaderNavFloatingButtons bookKey={bookKey} />
      {viewSettings.showGoToLibraryButton && (
        <LibraryFloatingButton onGoToLibrary={onGoToLibrary} />
      )}
      <SearchFloatingButton bookKey={bookKey} />
      <FloatingSpeakButton bookKey={bookKey} />
      <TOCFloatingButton bookKey={bookKey} />
      <Annotator bookKey={bookKey} contentInsets={contentInsets} />
      <SearchResultsNav bookKey={bookKey} gridInsets={gridInsets} />
      <BooknotesNav bookKey={bookKey} gridInsets={gridInsets} toc={bookDoc.toc || []} />
      <FootnotePopup bookKey={bookKey} bookDoc={bookDoc} />
      {pageJumpOpen && (
        <div
          className='fixed inset-0 z-40'
          onMouseDown={() => setPageJumpOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPageJumpOpen(false);
          }}
        >
          <div
            className='eink-bordered bg-base-100/95 absolute bottom-24 left-1/2 -translate-x-1/2 rounded-xl px-4 py-3 shadow-lg'
            onMouseDown={(e) => e.stopPropagation()}
          >
            <label className='mb-2 block text-xs text-base-content/70'>
              {_('Jump to Location')}
            </label>
            <PageJumpInput
              bookKey={bookKey}
              showFraction
              autoEdit
              onEditEnd={() => setPageJumpOpen(false)}
              className='text-base'
            />
          </div>
        </div>
      )}
      <FooterBar
        bookKey={bookKey}
        bookFormat={book.format}
        section={section}
        pageinfo={pageinfo}
        isHoveredAnim={false}
        gridInsets={gridInsets}
      />
      <ReadingStatsTracker bookKey={bookKey} />
    </div>
  );
};

export const BookCell = React.memo(BookCellInner);

const BooksGrid: React.FC<BooksGridProps> = ({ bookKey, onCloseBook, onGoToLibrary }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  // Per-field selectors — see store/readerProgressStore.ts header. The grid
  // only re-renders on hoveredBookKey changes (header/footer toggle);
  // setGridInsets is a stable action ref.
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const setGridInsets = useReaderStore((s) => s.setGridInsets);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const sideBarBookKey = useSidebarStore((s) => s.sideBarBookKey);
  const [dropdownOpenBook, setDropdownOpenBook] = useState<string>('');

  const { safeAreaInsets: screenInsets } = useThemeStore();

  useEffect(() => {
    if (!sideBarBookKey) return;
    const bookData = getBookData(sideBarBookKey);
    if (!bookData || !bookData.book) return;
    document.title = bookData.book.title;
    // The OS window title is invisible but is what Alt+Tab and screen readers
    // announce, so name the book there too — otherwise every window is just
    // "Readest" and blind users cannot tell them apart.
    if (appService?.hasWindow) {
      tauriSetWindowTitle(bookData.book.title);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideBarBookKey, appService?.hasWindow]);
  const gridInsets = useMemo<Insets>(
    () => ({
      top: screenInsets?.top ?? 0,
      right: screenInsets?.right ?? 0,
      bottom: screenInsets?.bottom ?? 0,
      left: screenInsets?.left ?? 0,
    }),
    [screenInsets],
  );

  useEffect(() => {
    if (!screenInsets) return;
    setGridInsets(bookKey, gridInsets);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, gridInsets]);

  // Stable cross-cell setter for the dropdown bookkeeping — used by the
  // memoized onDropdownOpenChange callback inside each BookCell.
  const setDropdownOpenForBook = useCallback((bookKey: string, isOpen: boolean) => {
    setDropdownOpenBook(isOpen ? bookKey : '');
  }, []);

  if (!screenInsets) return null;

  const appServiceHasRoundedWindow = !!appService?.hasRoundedWindow;

  return (
    <div
      className={clsx('books-grid bg-base-100 relative grid h-full min-w-0 flex-1')}
      role='main'
      aria-label={_('Books Content')}
    >
      <BookCell
        key={bookKey}
        bookKey={bookKey}
        index={0}
        gridInsets={gridInsets}
        screenInsets={screenInsets}
        appServiceHasRoundedWindow={appServiceHasRoundedWindow}
        isHoveredAnim={false}
        hoveredBookKey={hoveredBookKey}
        isDropdownOpen={dropdownOpenBook === bookKey}
        setDropdownOpenForBook={setDropdownOpenForBook}
        onCloseBook={onCloseBook}
        onGoToLibrary={onGoToLibrary}
      />
    </div>
  );
};

export default BooksGrid;
