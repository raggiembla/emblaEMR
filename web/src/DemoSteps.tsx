import { useEffect } from 'react';
import walkthrough from '../../docs/WALKTHROUGH-purchasing.md?raw';

// "Demo steps" (3.12.2026): the purchasing walkthrough (docs/WALKTHROUGH-purchasing.md) in a dialog, so the steps are
// at hand while trying the system. The file is read at build time, so the dialog and the document never differ.
// A small Markdown renderer for what the document uses: headings, paragraphs, lists, tables, rules, **bold**, *italic*,
// `code` and [links](url). The text is our own file, escaped before the inline markup is applied.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s: string) => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  .replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>')
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
  .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');

function render(md: string): string {
  const lines = md.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { const n = Math.min(h[1].length + 1, 5); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
    if (/^-{3,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (line.trim().startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
        body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const li = /^(\s*)(\d+\.|-)\s+(.*)$/.exec(line);
    if (li) {
      // A list, with one level of nesting by indentation; indented plain lines continue the previous item.
      const ordered = li[2] !== '-';
      const items: { text: string; sub: string[]; subOrdered: boolean }[] = [];
      while (i < lines.length) {
        const m = /^(\s*)(\d+\.|-)\s+(.*)$/.exec(lines[i]);
        if (m && m[1].length === 0) { items.push({ text: m[3], sub: [], subOrdered: m[2] !== '-' }); i++; continue; }
        if (m && items.length) { items[items.length - 1].sub.push(m[3]); items[items.length - 1].subOrdered = m[2] !== '-'; i++; continue; }
        if (lines[i].startsWith('   ') && lines[i].trim() && items.length) {
          const it = items[items.length - 1];
          if (it.sub.length) it.sub[it.sub.length - 1] += ` ${lines[i].trim()}`; else it.text += ` ${lines[i].trim()}`;
          i++; continue;
        }
        break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((it) => `<li>${inline(it.text)}${it.sub.length
        ? `<${it.subOrdered ? 'ol' : 'ul'}>${it.sub.map((s) => `<li>${inline(s)}</li>`).join('')}</${it.subOrdered ? 'ol' : 'ul'}>` : ''}</li>`).join('')}</${tag}>`);
      continue;
    }
    // A paragraph: consecutive plain lines.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\||\s*(\d+\.|-)\s|-{3,}\s*$)/.test(lines[i])) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

const HTML = render(walkthrough);

export default function DemoSteps({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="ds-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ds-dialog" role="dialog" aria-modal="true" aria-label="Demo steps">
        <div className="ds-head">
          <b>Demo steps</b>
          <span className="muted small">docs/WALKTHROUGH-purchasing.md · with Demo on, the buttons glow with these step numbers</span>
          <span style={{ flex: 1 }} />
          <button type="button" className="ds-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {/* Our own document, escaped before the inline markup is applied (see render above). */}
        <div className="ds-body" dangerouslySetInnerHTML={{ __html: HTML }} />
      </div>
    </div>
  );
}
