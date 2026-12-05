import { useViewportWidth } from '@/hooks/useViewportWidth';
import { useNotebookStore } from '@/store/notebookStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { getDockedPanels } from '../utils/panelLayout';

export function usePanelLayout() {
  const width = useViewportWidth();
  const sidebar = useSidebarStore((s) =>
    s.isSideBarPinned && s.isSideBarVisible ? s.sideBarWidth : null,
  );
  const notebook = useNotebookStore((s) =>
    s.isNotebookPinned && s.isNotebookVisible ? s.notebookWidth : null,
  );
  return { ...getDockedPanels(width, sidebar, notebook), isMobile: width < 640 };
}
