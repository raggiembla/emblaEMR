import { createContext, useContext } from 'react';

/** The sidebar folded to an icon rail or open; the toggle sits in the top bar. Remembered per browser (App.tsx). */
export const SidebarContext = createContext<{ collapsed: boolean; setCollapsed: (v: boolean) => void }>({ collapsed: false, setCollapsed: () => {} });
export const useSidebar = () => useContext(SidebarContext);

/** Guide mode (learning the purchasing walkthrough): buttons to press get an orange ring and their step no.
 *  Marked with data-guide="<step>"; the BC pages get it as ?guide=1. Switch in the top bar, remembered per browser. */
export const GuideContext = createContext<{ guide: boolean; setGuide: (v: boolean) => void }>({ guide: false, setGuide: () => {} });
export const useGuide = () => useContext(GuideContext);
