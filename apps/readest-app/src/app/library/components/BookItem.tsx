import clsx from 'clsx';
import { useEffect, useState } from 'react';
import {
  MdCheckCircle,
  MdCheckCircleOutline,
  MdDelete,
  MdDeleteOutline,
  MdDevices,
} from 'react-icons/md';
import { LiaHeadphonesSolid, LiaInfoCircleSolid } from 'react-icons/lia';

import { Book } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { LibraryCoverFitType, LibraryViewModeType } from '@/types/settings';
import { formatAuthors, formatDescription, formatSeries } from '@/utils/book';
import ReadingProgress from './ReadingProgress';
import BookCover from '@/components/BookCover';

interface BookItemProps {
  book: Book;
  mode: LibraryViewModeType;
  coverFit: LibraryCoverFitType;
  isSelectMode: boolean;
  bookSelected: boolean;
  /** 导入自动归组后"前往查看"时短暂高亮。 */
  isHighlighted?: boolean;
  showBookDetailsModal: (book: Book) => void;
  handleBookPurge: (book: Book, syncBooks?: boolean) => Promise<boolean>;
  showTimeRemaining: boolean;
  onOpen?: () => void;
}

const BookItem: React.FC<BookItemProps> = ({
  book,
  mode,
  coverFit,
  isSelectMode,
  bookSelected,
  isHighlighted = false,
  showBookDetailsModal,
  handleBookPurge,
  showTimeRemaining,
  onOpen,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const iconSize15 = useResponsiveSize(15);

  // Two-step delete: the first click arms the confirm state (button turns
  // red), the second click purges the book. Leaving the book resets it.
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  useEffect(() => {
    if (!deleteConfirm) return;
    const timer = window.setTimeout(() => setDeleteConfirm(false), 4000);
    return () => window.clearTimeout(timer);
  }, [deleteConfirm]);

  const [coverAspect, setCoverAspect] = useState<number | null>(null);
  useEffect(() => {
    setCoverAspect(null);
  }, [book.hash, book.metadata?.coverImageUrl, book.coverImageUrl]);

  const CELL_ASPECT_RATIO = 28 / 41;
  const fitCoverInGrid = mode === 'grid' && coverFit === 'fit' && coverAspect !== null;
  const shouldShrinkWidth = fitCoverInGrid && coverAspect! < CELL_ASPECT_RATIO;
  const bookitemMainStyle = fitCoverInGrid
    ? {
        aspectRatio: coverAspect!,
        ...(shouldShrinkWidth ? { width: `${(coverAspect! / CELL_ASPECT_RATIO) * 100}%` } : {}),
      }
    : undefined;

  const seriesText = formatSeries(book.metadata?.series, book.metadata?.seriesIndex);

  return (
    <div
      role='none'
      className={clsx(
        'book-item flex',
        mode === 'grid' && 'h-full flex-col justify-end',
        mode === 'list' && 'min-h-28 flex-row gap-4 overflow-hidden',
        mode === 'list' ? 'library-list-item' : 'library-grid-item',
        appService?.hasContextMenu ? 'cursor-pointer' : '',
      )}
      onClick={(e) => {
        e.stopPropagation();
        if (!(e.target as HTMLElement).closest('button')) onOpen?.();
      }}
      onMouseLeave={() => setDeleteConfirm(false)}
    >
      <div
        className={clsx(
          'bookitem-main relative flex justify-center overflow-hidden rounded',
          !fitCoverInGrid && 'aspect-[28/41]',
          coverFit === 'crop' && 'shadow-md',
          isHighlighted && 'ring-2 ring-blue-500 ring-offset-2 ring-offset-base-100',
          mode === 'grid' && 'items-end',
          mode === 'list' && 'w-20 shrink-0 items-center',
        )}
        style={bookitemMainStyle}
      >
        <BookCover
          mode={mode}
          book={book}
          coverFit={coverFit}
          showSpine={settings.librarySkeuomorphicCovers}
          imageClassName={clsx(
            'shadow-md',
            settings.librarySkeuomorphicCovers ? 'rounded-none' : 'rounded',
          )}
          onAspectRatioChange={setCoverAspect}
        />
        {book.lanSource && (
          <div
            className='absolute left-1 top-1 flex max-w-[calc(100%-0.5rem)] items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white shadow-sm'
            title={book.lanSource.deviceName}
          >
            <MdDevices className='shrink-0' />
            <span className='truncate'>{book.lanSource.deviceName}</span>
          </div>
        )}
        {bookSelected && (
          <div className='absolute inset-0 bg-black opacity-30 transition-opacity duration-300'></div>
        )}
        {isSelectMode && (
          <div className='absolute bottom-1 right-1'>
            {bookSelected ? (
              <MdCheckCircle className='fill-blue-500' />
            ) : (
              <MdCheckCircleOutline className='fill-gray-300 drop-shadow-sm' />
            )}
          </div>
        )}
      </div>
      <div
        className={clsx(
          'flex min-w-0 w-full flex-col p-0',
          mode === 'grid' && 'pt-2',
          mode === 'list' && 'gap-1 py-0',
        )}
      >
        <div className={clsx('min-w-0 flex-1', mode === 'list' && 'flex flex-col gap-1')}>
          <h4
            className={clsx(
              'overflow-hidden text-ellipsis font-semibold',
              mode === 'grid' && 'block whitespace-nowrap text-[0.6em] text-xs',
              mode === 'list' && 'text-base max-sm:[overflow-wrap:anywhere] sm:line-clamp-1',
            )}
          >
            {onOpen ? (
              <button className='w-full truncate text-start' onClick={onOpen}>
                {book.title}
              </button>
            ) : (
              book.title
            )}
          </h4>
          {mode === 'list' && (
            <p className='text-neutral-content line-clamp-1 text-sm'>
              {formatAuthors(book.author, book.primaryLanguage) || ''}
            </p>
          )}
        </div>
        {mode === 'list' && seriesText && (
          <p className='text-neutral-content line-clamp-1 text-sm'>{seriesText}</p>
        )}
        {mode === 'list' && (
          <h4 className='text-neutral-content line-clamp-1 text-sm'>
            {formatDescription(book.metadata?.description)}
          </h4>
        )}
        <div
          className={clsx(
            'flex items-center',
            book.progress || book.readingStatus ? 'justify-between' : 'justify-end',
          )}
          style={{
            height: `${iconSize15}px`,
            minHeight: `${iconSize15}px`,
          }}
        >
          {(book.progress || book.readingStatus) && (
            <ReadingProgress book={book} showTimeRemaining={showTimeRemaining} />
          )}
          <div className='flex shrink-0 items-center justify-center gap-x-2'>
            <button
              aria-label={_('Show Book Details')}
              className='show-detail-button -m-2 p-2 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:!pointer-events-auto focus-visible:!opacity-100'
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                showBookDetailsModal(book);
              }}
            >
              <div className='pt-[2px] sm:pt-[1px]'>
                <LiaInfoCircleSolid size={iconSize15} />
              </div>
            </button>
            <button
              aria-label={deleteConfirm ? _('Confirm Delete') : _('Delete Book')}
              title={deleteConfirm ? _('Confirm Delete') : _('Delete Book')}
              className={clsx(
                'show-delete-button -m-2 p-2 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:!pointer-events-auto focus-visible:!opacity-100',
                deleteConfirm && 'text-error',
              )}
              onPointerDown={(e) => e.stopPropagation()}
              onBlur={() => setDeleteConfirm(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && deleteConfirm) {
                  e.stopPropagation();
                  setDeleteConfirm(false);
                }
              }}
              onClick={() => {
                if (deleteConfirm) {
                  setDeleteConfirm(false);
                  void handleBookPurge(book, false);
                } else {
                  setDeleteConfirm(true);
                }
              }}
            >
              <div className='pt-[2px] sm:pt-[1px]'>
                {deleteConfirm ? (
                  <MdDelete size={iconSize15} />
                ) : (
                  <MdDeleteOutline size={iconSize15} />
                )}
              </div>
            </button>
            {book.hasNarration && (
              <div
                className='pt-[2px] sm:pt-[1px]'
                title={_('Includes narration')}
                aria-label={_('Includes narration')}
              >
                <LiaHeadphonesSolid size={iconSize15} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default BookItem;
