import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  beginOpening,
  finishOpening,
  takeOpeningTimeFromUrl,
  useBookOpening,
} from '@/store/bookOpening';
import { BOOK_IDS_SEPARATOR } from '@/services/constants';
import { useTranslation } from '@/hooks/useTranslation';
import Spinner from './Spinner';

export default function BookOpeningStatus() {
  const visible = useBookOpening((state) => state.visible);
  const pathname = usePathname();
  useEffect(() => {
    const { opening } = useBookOpening.getState();
    if (pathname === '/reader' || pathname?.startsWith('/reader/')) {
      const params = new URLSearchParams(window.location.search);
      const hash = (params.get('ids') || pathname.split('/reader/')[1])?.split(
        BOOK_IDS_SEPARATOR,
      )[0];
      const startedAt = takeOpeningTimeFromUrl();
      if (hash && !opening && startedAt !== undefined) beginOpening(hash, startedAt);
    } else {
      finishOpening(opening);
    }
  }, [pathname]);
  const _ = useTranslation();
  return visible ? (
    <div className='pointer-events-none fixed inset-0 z-50'>
      <Spinner loading label={_('Opening book…')} />
    </div>
  ) : null;
}
