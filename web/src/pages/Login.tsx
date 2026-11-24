import { useEffect, useState, type FormEvent } from 'react';
import type { DemoUser } from '../types';
import { REGION_LABEL } from '../format';

// Show-off for demos, off by default: ?demo makes the usual demo user (cpo@boston.example) pulse in the list;
// ?demo=<email> picks another user. The browser remembers it (signing out drops the ?demo from the address)
// until ?demo=off.
const DEMO_KEY = 'emblaemr.demoPick';
const DEMO_PARAM = new URLSearchParams(window.location.search).get('demo');
// Read when the app loads, on any page: ?demo=off must work while signed in too.
try {
  if (DEMO_PARAM === 'off') localStorage.removeItem(DEMO_KEY);
  else if (DEMO_PARAM !== null) localStorage.setItem(DEMO_KEY, DEMO_PARAM || 'cpo@boston.example');
} catch { /* storage blocked: the URL alone decides */ }
function demoPick(): string | null {
  try {
    return localStorage.getItem(DEMO_KEY);
  } catch {
    return DEMO_PARAM === null || DEMO_PARAM === 'off' ? null : DEMO_PARAM || 'cpo@boston.example';
  }
}

export default function Login({ onSignIn }: { onSignIn: (email: string, password: string) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<DemoUser[]>([]);
  const [DEMO_PICK] = useState(demoPick);

  useEffect(() => {
    fetch('/api/auth/demo-users').then((r) => (r.ok ? r.json() : [])).then(setDemo).catch(() => setDemo([]));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSignIn(email, password);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand dark">embla<span>EMR</span></div>
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button className="primary" disabled={busy}>Sign in</button>
        {error && <p className="error">{error}</p>}
        <p className="muted small">Synthetic data (Synthea). No real patients.</p>
      </form>

      {!!demo.length && (
        <section className="card login-demo">
          <h3>Demo users</h3>
          <p className="muted small">Every password is <b>embla</b>. Click one to fill in the form.</p>
          <table className="grid compact clickable">
            <thead><tr><th>User</th><th>Clinic · role</th></tr></thead>
            <tbody>
              {demo.map((u) => (
                <tr key={u.email} onClick={() => { setEmail(u.email); setPassword('embla'); }}
                  className={u.email === DEMO_PICK ? (email === u.email ? 'demo-pick picked' : 'demo-pick') : undefined}
                  title={u.email === DEMO_PICK ? 'This is the one. Click me!' : undefined}>
                  <td>
                    {u.email === DEMO_PICK ? <span className="shimmer">{u.name}</span> : u.name}
                    {u.email === DEMO_PICK && <span className="demo-badge">★ Demo pick</span>}
                    <div className="muted small">{u.email}</div>
                  </td>
                  <td>
                    {u.memberships.map((m) => (
                      <div key={m.tenantId} className="small">
                        <span className={`region region-${m.region}`}>{REGION_LABEL[m.region]}</span> {m.tenantName} · {m.roles.join(', ')}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
