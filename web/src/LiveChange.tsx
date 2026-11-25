import { useEffect, useRef, useState } from 'react';
import { LIVE, THEMES } from './live';

// Shows what live.ts says: the theme (CSS variables), a banner, and confetti whenever the stamp changes.
// Vite's hot update re-renders this without a page reload, so the change appears in front of the audience.

const COLORS = ['#f5a623', '#e0663a', '#10a39a', '#7b4bd0', '#1a73c9', '#3f9b5a', '#e5484d', '#ffd166'];

export default function LiveChange() {
  const [burst, setBurst] = useState(0);
  const [bannerAt, setBannerAt] = useState<string | null>(null);
  // The stamp the page loaded with. Confetti only for a later, different stamp (safe with React's double effects in dev).
  const seenStamp = useRef(LIVE.stamp);

  // Theme: set the CSS variables on the page, with a smooth colour transition.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('live-transition');
    for (const [k, v] of Object.entries(THEMES[LIVE.theme] ?? THEMES.embla)) root.style.setProperty(k, v);
  }, [LIVE.theme]); // eslint-disable-line react-hooks/exhaustive-deps

  // Confetti and banner time: only when the stamp changes after the page has loaded, not on first load.
  useEffect(() => {
    if (LIVE.stamp === seenStamp.current) return;
    seenStamp.current = LIVE.stamp;
    if (!LIVE.stamp) return;
    setBurst((b) => b + 1);
    setBannerAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  }, [LIVE.stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {LIVE.banner && (
        <div key={LIVE.banner + LIVE.stamp} className="live-banner" role="status">
          <span className="live-spark">✦</span> {LIVE.banner}
          {bannerAt && <span className="live-time"> · changed live at {bannerAt}</span>}
        </div>
      )}
      {burst > 0 && <Confetti key={burst} />}
    </>
  );
}

function Confetti() {
  const [pieces] = useState(() => Array.from({ length: 160 }, (_, i) => ({
    left: Math.random() * 100,
    delay: Math.random() * 0.6,
    duration: 2.2 + Math.random() * 1.8,
    size: 6 + Math.random() * 8,
    color: COLORS[i % COLORS.length],
    spin: Math.random() * 720 - 360,
    drift: Math.random() * 160 - 80,
    round: Math.random() < 0.3,
  })));
  const [done, setDone] = useState(false);
  useEffect(() => { const t = setTimeout(() => setDone(true), 4800); return () => clearTimeout(t); }, []);
  if (done) return null;
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <span key={i} style={{
          left: `${p.left}%`, width: p.size, height: p.round ? p.size : p.size * 0.45, background: p.color,
          borderRadius: p.round ? '50%' : 2, animationDelay: `${p.delay}s`, animationDuration: `${p.duration}s`,
          ['--spin' as string]: `${p.spin}deg`, ['--drift' as string]: `${p.drift}px`,
        }} />
      ))}
    </div>
  );
}
