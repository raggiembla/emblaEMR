import { createContext, useContext } from 'react';

/** The sidebar folded to an icon rail or open; the toggle sits in the top bar. Remembered per browser (App.tsx). */
export const SidebarContext = createContext<{ collapsed: boolean; setCollapsed: (v: boolean) => void }>({ collapsed: false, setCollapsed: () => {} });
export const useSidebar = () => useContext(SidebarContext);
