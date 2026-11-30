import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { postJson, useApi } from '../api';
import { Status } from '../components';
import { dateTime } from '../format';
import { useSession } from '../session';

// Nymbl mock-up: Maintenance → Billing → HCPCS Tree (30.11.2026, from two screenshots). Folders group HCPCS codes by
// device type or amputation level; a code can sit in several folders. Edits are a draft until Save Changes, as in
// Nymbl. Better than the screenshots: code count per folder, unsaved changes marked, search that opens the matching
// folders, a "BC" tag with the Business Central items that carry the code, and the catalogue codes missing from the
// tree. Nothing is sent to BC: BC's item master owns the item → HCPCS link.

type Kind = 'folder' | 'code';
interface TreeNode { id: number; parentId: number | null; kind: Kind; name: string | null; code: string | null; description: string | null }
interface CatalogueItem { itemNo: string; name: string }
interface Tree { nodes: TreeNode[]; catalogue: Record<string, CatalogueItem[]>; updatedAt: string | null; updatedBy: string | null }
interface Saved extends Tree { summary: { added: number; changed: number; removed: number }; idMap: Record<string, number> }
interface Editing { id: number | null; kind: Kind; parentId: number | null; name: string; code: string; description: string }

const CODE = /^[A-Z][0-9]{4}$/;
const same = (a: TreeNode, b: TreeNode) =>
  a.parentId === b.parentId && a.name === b.name && a.code === b.code && a.description === b.description;

export default function HcpcsTree() {
  const { can } = useSession();
  const canEdit = can('billing.write');
  const tree = useApi<Tree>('/hcpcs-tree');
  const [draft, setDraft] = useState<TreeNode[]>([]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [selected, setSelected] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [nextId, setNextId] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tree.data) return;
    const nodes = tree.data.nodes;
    setDraft(nodes);
    // Like Nymbl: the first folder and its first sub-folder start open.
    const first = nodes.find((n) => n.parentId === null && n.kind === 'folder');
    const sub = first && nodes.find((n) => n.parentId === first.id && n.kind === 'folder');
    setOpen((o) => (o.size ? o : new Set([first?.id, sub?.id].filter((x): x is number => x !== undefined))));
  }, [tree.data]);

  useEffect(() => {
    if (menu === null) return;
    const close = () => setMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menu]);

  const original = useMemo(() => new Map((tree.data?.nodes ?? []).map((n) => [n.id, n])), [tree.data]);
  const byId = useMemo(() => new Map(draft.map((n) => [n.id, n])), [draft]);
  const children = useMemo(() => {
    const m = new Map<number | null, TreeNode[]>();
    for (const n of draft) m.set(n.parentId, [...(m.get(n.parentId) ?? []), n]);
    return m;
  }, [draft]);
  const kids = (id: number | null) => children.get(id) ?? [];
  const descendants = (id: number): TreeNode[] => kids(id).flatMap((c) => [c, ...descendants(c.id)]);
  const folderPath = (id: number | null): string => {
    const parts: string[] = [];
    let cur = id === null ? undefined : byId.get(id);
    while (cur) {
      parts.unshift(cur.name ?? '');
      cur = cur.parentId === null ? undefined : byId.get(cur.parentId);
    }
    return parts.join(' › ');
  };

  const changedIds = useMemo(() => new Set(draft.filter((n) => {
    const o = original.get(n.id);
    return !o || !same(o, n);
  }).map((n) => n.id)), [draft, original]);
  const removedCount = [...original.keys()].filter((id) => !byId.has(id)).length;
  const dirty = removedCount > 0 || changedIds.size > 0
    || draft.map((n) => n.id).join() !== (tree.data?.nodes ?? []).map((n) => n.id).join();

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Search: matching codes and folders, their folders above, and everything inside a matching folder.
  const text = q.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!text) return null;
    const hit = (n: TreeNode) => (n.kind === 'folder' ? n.name ?? '' : `${n.code} ${n.description}`).toLowerCase().includes(text);
    const show = new Set<number>();
    const mark = (n: TreeNode, inHit: boolean): boolean => {
      const self = hit(n);
      let any = false;
      for (const c of children.get(n.id) ?? []) if (mark(c, inHit || self)) any = true;
      if (self || any || inHit) show.add(n.id);
      return self || any;
    };
    for (const r of children.get(null) ?? []) mark(r, false);
    return show;
  }, [text, children]);
  const hits = visible ? draft.filter((n) => n.kind === 'code' && visible.has(n.id)).length : 0;

  const folders = draft.filter((n) => n.kind === 'folder');
  const allOpen = folders.length > 0 && folders.every((f) => open.has(f.id));
  const catalogue = tree.data?.catalogue ?? {};
  const missing = Object.keys(catalogue).filter((c) => !draft.some((n) => n.code === c)).sort();
  const isOpen = (id: number) => (visible ? true : open.has(id));
  const toggle = (id: number) => {
    setSelected(id);
    setOpen((o) => {
      const s = new Set(o);
      if (s.has(id)) s.delete(id); else s.add(id);
      return s;
    });
  };

  function moveSibling(n: TreeNode, dir: -1 | 1) {
    const sibs = kids(n.parentId);
    const other = sibs[sibs.findIndex((s) => s.id === n.id) + dir];
    if (!other) return;
    setDraft((d) => {
      const copy = [...d];
      const a = copy.findIndex((x) => x.id === n.id), b = copy.findIndex((x) => x.id === other.id);
      [copy[a], copy[b]] = [copy[b], copy[a]];
      return copy;
    });
  }

  function remove(n: TreeNode) {
    const gone = new Set([n.id, ...descendants(n.id).map((x) => x.id)]);
    if (gone.size > 1 && !confirm(`Delete folder ${n.name} and the ${gone.size - 1} folders and codes inside it?`)) return;
    setDraft((d) => d.filter((x) => !gone.has(x.id)));
    if (editing && editing.id !== null && gone.has(editing.id)) setEditing(null);
  }

  function startNew(kind: Kind, parentId: number | null, code = '') {
    setMenu(null);
    setError(null);
    if (parentId !== null) setOpen((o) => new Set(o).add(parentId));
    setEditing({ id: null, kind, parentId, name: '', code, description: '' });
  }

  function startEdit(n: TreeNode) {
    setMenu(null);
    setError(null);
    setEditing({ id: n.id, kind: n.kind, parentId: n.parentId, name: n.name ?? '', code: n.code ?? '', description: n.description ?? '' });
  }

  function apply() {
    if (!editing) return;
    const e = editing;
    let node: TreeNode;
    if (e.kind === 'folder') {
      const name = e.name.trim();
      if (!name) return setError('The folder needs a name');
      if (kids(e.parentId).some((s) => s.kind === 'folder' && s.id !== e.id && (s.name ?? '').toLowerCase() === name.toLowerCase())) {
        return setError(`There is already a folder ${name} there`);
      }
      node = { id: e.id ?? nextId, parentId: e.parentId, kind: 'folder', name, code: null, description: null };
    } else {
      const code = e.code.trim().toUpperCase();
      const description = e.description.trim().toUpperCase();
      if (!CODE.test(code)) return setError('An HCPCS code is a letter and four digits, like L1970');
      if (!description) return setError('The code needs a description');
      if (e.parentId === null) return setError('Pick the folder the code goes in');
      if (kids(e.parentId).some((s) => s.kind === 'code' && s.id !== e.id && s.code === code)) {
        return setError(`${code} is already in ${folderPath(e.parentId)}`);
      }
      node = { id: e.id ?? nextId, parentId: e.parentId, kind: 'code', name: null, code, description };
    }
    setDraft((d) => {
      if (e.id === null) return [...d, node];
      const old = d.find((x) => x.id === e.id);
      // Moved to another folder: it goes last there.
      if (old && old.parentId !== node.parentId) return [...d.filter((x) => x.id !== e.id), node];
      return d.map((x) => (x.id === e.id ? node : x));
    });
    if (e.id === null) setNextId((i) => i - 1);
    if (node.parentId !== null) setOpen((o) => new Set(o).add(node.parentId as number));
    setSelected(node.id);
    setEditing(null);
    setError(null);
  }

  function cancel() {
    if (dirty && !confirm('Discard the unsaved changes?')) return;
    setDraft(tree.data?.nodes ?? []);
    setEditing(null);
    setError(null);
  }

  async function save() {
    // Depth first: every folder before what is in it, and the order inside a folder as shown.
    const ordered: TreeNode[] = [];
    const walk = (p: number | null) => kids(p).forEach((n) => { ordered.push(n); walk(n.id); });
    walk(null);
    setSaving(true);
    setError(null);
    try {
      const r = await postJson<Saved>('/hcpcs-tree', { nodes: ordered });
      setOpen((o) => new Set([...o].map((id) => r.idMap[String(id)] ?? id)));
      setSelected((s) => (s === null ? null : r.idMap[String(s)] ?? s));
      tree.setData(r);
      setDraft(r.nodes);
      setEditing(null);
      setNotice(`Saved: ${r.summary.added} added, ${r.summary.changed} changed, ${r.summary.removed} removed.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function editor(depth: number) {
    if (!editing) return null;
    const e = editing;
    const inside = new Set(e.id === null ? [] : [e.id, ...descendants(e.id).map((x) => x.id)]);
    const choices = folders.filter((f) => !inside.has(f.id)).map((f) => ({ id: f.id, label: folderPath(f.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const set = (patch: Partial<Editing>) => setEditing({ ...e, ...patch });
    return (
      <div className="hc-editor" style={{ marginLeft: `${depth * 1.25 + 1.6}rem` }} onKeyDown={(ev) => { if (ev.key === 'Escape') setEditing(null); }}>
        <strong>{e.id === null ? (e.kind === 'folder' ? 'New folder' : 'New HCPCS') : (e.kind === 'folder' ? 'Edit folder' : `Edit ${e.code}`)}</strong>
        {e.kind === 'folder' ? (
          <label>Name<input autoFocus value={e.name} maxLength={80} onChange={(ev) => set({ name: ev.target.value })}
            onKeyDown={(ev) => { if (ev.key === 'Enter') apply(); }} /></label>
        ) : (
          <>
            <label className="hc-code-input">Code<input autoFocus value={e.code} maxLength={5} placeholder="L1970"
              onChange={(ev) => set({ code: ev.target.value.toUpperCase() })} /></label>
            <label className="hc-desc-input">Description<input value={e.description} maxLength={400} placeholder="CMS long description"
              onChange={(ev) => set({ description: ev.target.value })} onKeyDown={(ev) => { if (ev.key === 'Enter') apply(); }} /></label>
          </>
        )}
        <label>{e.kind === 'folder' ? 'Inside' : 'Folder'}
          <select value={e.parentId ?? ''} onChange={(ev) => set({ parentId: ev.target.value === '' ? null : Number(ev.target.value) })}>
            <option value="">{e.kind === 'folder' ? 'Top level' : 'Pick a folder'}</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        {e.kind === 'code' && CODE.test(e.code) && catalogue[e.code] && (
          <span className="hc-bc" title={catalogue[e.code].map((i) => `${i.itemNo} ${i.name}`).join('\n')}>
            In BC: {catalogue[e.code].map((i) => i.itemNo).join(', ')}
          </span>
        )}
        <span className="hc-editor-actions">
          <button onClick={() => setEditing(null)}>Cancel</button>
          <button className="primary" onClick={apply}>{e.id === null ? 'Add' : 'Apply'}</button>
        </span>
      </div>
    );
  }

  function renderNode(n: TreeNode, depth: number): ReactNode {
    if (visible && !visible.has(n.id)) return null;
    const folder = n.kind === 'folder';
    const opened = folder && isOpen(n.id);
    const items = !folder ? catalogue[n.code ?? ''] ?? [] : [];
    const sibs = kids(n.parentId);
    const pos = sibs.findIndex((s) => s.id === n.id);
    const codes = folder ? descendants(n.id).filter((x) => x.kind === 'code').length : 0;
    return (
      <li key={n.id}>
        <div className={`hc-row${folder ? ' folder' : ''}${selected === n.id ? ' selected' : ''}${changedIds.has(n.id) ? ' changed' : ''}`}
          style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}>
          {folder
            ? <button className="hc-toggle" onClick={() => toggle(n.id)} aria-expanded={opened} aria-label={opened ? 'Close' : 'Open'}>{opened ? '▾' : '▸'}</button>
            : <span className="hc-toggle" />}
          {folder
            ? <span className="hc-folder" onClick={() => toggle(n.id)}>{n.name}<span className="hc-count">{codes}</span></span>
            : <span className="hc-code" onClick={() => setSelected(n.id)}><b>{n.code}</b> — {n.description}</span>}
          {items.length > 0 && (
            <span className="hc-bc" title={`Business Central items with ${n.code}:\n${items.map((i) => `${i.itemNo} ${i.name}`).join('\n')}`}>
              BC {items.map((i) => i.itemNo).join(', ')}
            </span>
          )}
          {changedIds.has(n.id) && <span className="hc-unsaved">unsaved</span>}
          {canEdit && (
            <span className="hc-menu-wrap">
              <button className="hc-dots" aria-label={`Actions for ${n.name ?? n.code}`}
                onClick={(ev) => { ev.stopPropagation(); setMenu(menu === n.id ? null : n.id); }}>⋮</button>
              {menu === n.id && (
                <div className="hc-menu" onClick={(ev) => ev.stopPropagation()}>
                  {folder && <button onClick={() => startNew('code', n.id)}>Add HCPCS here</button>}
                  {folder && <button onClick={() => startNew('folder', n.id)}>Add sub-folder</button>}
                  <button onClick={() => startEdit(n)}>{folder ? 'Rename / move' : 'Edit / move'}</button>
                  <button disabled={pos <= 0 || !!visible} onClick={() => { setMenu(null); moveSibling(n, -1); }}>Move up</button>
                  <button disabled={pos >= sibs.length - 1 || !!visible} onClick={() => { setMenu(null); moveSibling(n, 1); }}>Move down</button>
                  <button className="danger" onClick={() => { setMenu(null); remove(n); }}>Delete</button>
                </div>
              )}
            </span>
          )}
        </div>
        {editing && editing.id === n.id && editor(depth)}
        {opened && (
          <ul>
            {kids(n.id).map((c) => renderNode(c, depth + 1))}
            {editing && editing.id === null && editing.parentId === n.id && <li>{editor(depth + 1)}</li>}
          </ul>
        )}
      </li>
    );
  }

  return (
    <>
      <div className="hc-head">
        <h1 className="page-title">HCPCS Tree</h1>
        <span style={{ flex: 1 }} />
        {canEdit && (
          <>
            <button className="link-button" disabled={!dirty || saving} onClick={cancel}>Cancel</button>
            <button className="primary" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save Changes'}</button>
          </>
        )}
      </div>
      <div className="crumbs">
        <span className="crumb-home">⌂ Clinic</span>
        <span className="muted">›</span><span className="muted">Maintenance</span>
        <span className="muted">›</span><span className="muted">Billing</span>
        <span className="muted">›</span><span>HCPCS Tree</span>
      </div>
      <Status {...tree} />
      {error && <p className="error">{error}</p>}
      {notice && !dirty && <p className="hc-notice">{notice}</p>}
      {tree.data && (
        <div className="hc-panel">
          <div className="hc-toolbar">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search folders and HCPCS" />
            {canEdit && <button onClick={() => startNew('folder', null)}>🗀 Add Folder</button>}
            {canEdit && <button onClick={() => startNew('code', selected !== null && byId.get(selected)?.kind === 'folder' ? selected : null)}>＋ Add HCPCS</button>}
            <button className="link-button" disabled={!!visible}
              onClick={() => setOpen(allOpen ? new Set() : new Set(folders.map((f) => f.id)))}>{allOpen ? '⌃ Collapse All' : '⌄ Expand All'}</button>
          </div>
          <p className="muted small hc-meta">
            {draft.filter((n) => n.kind === 'code').length} codes in {folders.length} folders
            {visible && <> · <b>{hits}</b> matching codes</>}
            {dirty && <> · <span className="hc-unsaved">unsaved changes</span></>}
            {tree.data.updatedAt && <> · last saved {dateTime(tree.data.updatedAt)}{tree.data.updatedBy ? ` by ${tree.data.updatedBy}` : ''}</>}
            {' · '}<span className="hc-bc">BC</span> = items in Business Central's item master with that code
          </p>
          {missing.length > 0 && (
            <p className="hc-missing">
              In the item catalogue but not in the tree:{' '}
              {missing.map((c) => canEdit
                ? <button key={c} className="hc-chip" title={`Add ${c} (${catalogue[c].map((i) => i.name).join(', ')})`} onClick={() => startNew('code', null, c)}>{c}</button>
                : <span key={c} className="hc-chip">{c}</span>)}
            </p>
          )}
          {editing && editing.id === null && editing.parentId === null && editor(0)}
          <ul className="hc-tree">
            {kids(null).map((n) => renderNode(n, 0))}
          </ul>
          {visible && hits === 0 && visible.size === 0 && <p className="muted">Nothing matches “{q}”.</p>}
        </div>
      )}
    </>
  );
}
