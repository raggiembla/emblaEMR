// "Change on the fly" for live demos. When the presenter says "change", Claude edits this file; Vite pushes it to every
// open browser within a second, without a page reload, so the audience sees the app change while they watch.
// stamp: set to a new number to fire confetti. theme: one of THEMES. banner: text shown at the top, or null.

export const LIVE = {
  stamp: 0,
  theme: 'embla' as ThemeName,
  banner: null as string | null,
};

export type ThemeName = 'embla' | 'teal' | 'nymbl' | 'sunset' | 'forest';

/** CSS variables per theme (see :root in styles.css). */
export const THEMES: Record<ThemeName, Record<string, string>> = {
  embla: { '--brand': '#0f4c81', '--accent': '#1a73c9', '--bg': '#f4f6f9' },
  teal: { '--brand': '#0b5f63', '--accent': '#10a39a', '--bg': '#f1f8f7' },
  nymbl: { '--brand': '#2b1a5e', '--accent': '#7b4bd0', '--bg': '#f6f4fb' },
  sunset: { '--brand': '#7a2e5c', '--accent': '#e0663a', '--bg': '#fdf6f1' },
  forest: { '--brand': '#24543a', '--accent': '#3f9b5a', '--bg': '#f3f7f2' },
};
