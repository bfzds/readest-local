import { useCallback, useEffect, useRef } from 'react';
import { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useAppRouter } from '@/hooks/useAppRouter';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader, showReaderWindow } from '@/utils/nav';
import { useSettingsStore } from '@/store/settingsStore';
import { beginOpening, finishOpening, useBookOpening } from '@/store/bookOpening';

/**
 * Shared "open this book" flow used both by per-item taps (`BookshelfItem`) and
 * the recently-read shelf. A stale in-place record is dropped instead of
 * bouncing the user into a broken reader.
 */
export const useOpenBook = (saveScroll: () => void) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const checking = useRef<ReturnType<typeof beginOpening> | undefined>(undefined);
  useEffect(() => () => finishOpening(checking.current), []);

  const openBook = useCallback(
    async (book: Book, cfi?: string, options?: { highlightSearchResult?: boolean }) => {
      // In-place books point at a file outside Books/<hash>/ that the user (or
      // another app) may have moved, renamed, or deleted between sessions. Probe
      // the source before navigating: if it's gone, drop the stale record
      // instead of opening the reader only to fail and bounce back.
      if (useBookOpening.getState().opening?.hash === book.hash) return;
      const opening = beginOpening(book.hash);
      checking.current = opening;
      const isCurrent = () => useBookOpening.getState().opening === opening;
      try {
        if (book.filePath && !book.deletedAt) {
          const available = await appService?.isBookAvailable(book);
          if (!isCurrent()) return;
          if (!available) {
            finishOpening(opening);
            eventDispatcher.dispatch('toast', {
              message: _(
                'Book file no longer exists. Confirm deletion to remove it from the library.',
              ),
              type: 'info',
            });
            eventDispatcher.dispatch('delete-books', { ids: [book.hash] });
            return;
          }
        }
        const params = new URLSearchParams();
        if (cfi) params.set('cfi', cfi);
        if (cfi && options?.highlightSearchResult) params.set('highlight', 'search');
        params.set('openingAt', String(opening.startedAt));
        const queryParams = params.toString();
        // Keep the library window alive for paired books. It owns the WebRTC
        // link and proxies range/config requests to the reader window.
        if (appService?.hasWindow && (book.lanSource || settings.openBookInNewWindow)) {
          await showReaderWindow(appService, [book.hash], queryParams);
          finishOpening(opening);
        } else {
          saveScroll();
          checking.current = undefined;
          navigateToReader(router, [book.hash], queryParams);
        }
      } catch (error) {
        if (!isCurrent()) return;
        finishOpening(opening);
        console.warn('Could not open book', error);
        eventDispatcher.dispatch('toast', { message: _('Unable to open book'), type: 'error' });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appService, router, settings.openBookInNewWindow, saveScroll, _],
  );

  return { openBook };
};
