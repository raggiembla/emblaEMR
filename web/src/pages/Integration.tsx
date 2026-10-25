import { useState } from 'react';
import { Link } from 'react-router';
import { postJson, useApi, usePolling } from '../api';
import { Card, MessagePill, Status } from '../components';
import { MESSAGE_LABEL, time } from '../format';
import { useSession } from '../session';
import type { BcApiLogEntry, IntegrationStatus, OutboxMessage } from '../types';

const FAILURE_RATES = [0, 0.1, 0.3, 0.5];

export default function Integration() {
  const { can } = useSession();
  const manage = can('integration.manage');
  const status = useApi<IntegrationStatus>('/integration/status');
  const [filter, setFilter] = useState('');
  const outbox = useApi<OutboxMessage[]>(`/integration/outbox${filter ? `?status=${filter}` : ''}`);
  const apiLog = useApi<BcApiLogEntry[]>('/integration/bc/api-log');
  const [actionError, setActionError] = useState<string | null>(null);

  usePolling(status.reload, 2000);
  usePolling(outbox.reload, 2000);
  usePolling(apiLog.reload, 2000);

  async function act(path: string, body: unknown = {}) {
    setActionError(null);
    try {
      await postJson(path, body);
      status.reload();
      outbox.reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  const s = status.data;
  return (
    <>
      <h1>Integration</h1>
      <p className="muted intro">
        emblaEMR → API gateway (simulated Azure API Management) → Business Central (simulated), as in the Clinics Template C4 model.
        Order changes are written to an outbox in the same transaction and sent in order, with retries.
      </p>
      <Status {...status} />
      {s && (
        <p className={`residency ${s.residency.sendsPatientData ? '' : 'restricted'}`}>
          <b>{s.residency.regionName} region.</b> {s.residency.policy}
        </p>
      )}
      {actionError && <p className="error">{actionError}</p>}
      {s && (
        <div className="stats">
          <div className="stat">
            <strong className={s.gateway.ok ? 'ok' : 'bad'}>{s.gateway.ok ? 'Up' : 'Down'}</strong>
            API gateway
            <span className="small">{s.gateway.error ?? s.gateway.url}</span>
          </div>
          <div className="stat">
            <strong className={s.bc.ok ? 'ok' : 'bad'}>{s.bc.ok ? 'Up' : 'Down'}</strong>
            Business Central
            {s.bc.ok && manage ? (
              <label className="small">
                Injected failures{' '}
                <select value={s.bc.failureRate ?? 0} onChange={(e) => act('/integration/bc/chaos', { failureRate: +e.target.value })}>
                  {FAILURE_RATES.map((r) => <option key={r} value={r}>{r * 100}%</option>)}
                </select>
              </label>
            ) : <span className="small">{s.bc.error}</span>}
          </div>
          <div className="stat">
            <strong>{s.catalog.items}</strong>
            Items from BC
            <span className="small">
              {s.catalog.error ?? (s.catalog.syncedAt ? `Synced ${time(s.catalog.syncedAt)}` : 'Not synced')}{' '}
              {manage && <button className="link" onClick={() => act('/integration/catalog/sync')}>Sync now</button>}
            </span>
          </div>
          <button className="stat" onClick={() => setFilter('pending')}><strong>{s.outbox.pending}</strong>Pending</button>
          <button className="stat" onClick={() => setFilter('failed')}>
            <strong className={s.outbox.failed ? 'bad' : ''}>{s.outbox.failed}</strong>Failed
          </button>
          <button className="stat" onClick={() => setFilter('sent')}><strong>{s.outbox.sent}</strong>Sent</button>
        </div>
      )}

      <Card title="Outbox">
        <div className="toolbar">
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">All messages</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
            <option value="sent">Sent</option>
          </select>
          {outbox.data && <span className="muted">{outbox.data.length} messages (latest 200)</span>}
        </div>
        <Status {...outbox} />
        <table className="grid compact">
          <thead><tr><th>#</th><th>Order</th><th>BC API</th><th>Status</th><th className="num">Attempts</th><th>Result / error</th><th>Created</th><th></th></tr></thead>
          <tbody>
            {outbox.data?.map((m) => (
              <tr key={m.id}>
                <td className="mono">{m.id}</td>
                <td><Link to={`/orders/${m.orderId}`} className="mono">{m.orderNo}</Link></td>
                <td>{MESSAGE_LABEL[m.kind] ?? m.kind}<div className="muted small mono">{String(m.payload.itemNo ?? '')}</div></td>
                <td><MessagePill status={m.status} /></td>
                <td className="num">{m.attempts}</td>
                <td className={m.lastError ? 'error' : ''}>
                  {m.result ?? m.lastError}
                  {m.status === 'pending' && m.nextAttemptAt && m.attempts > 0 && (
                    <div className="muted small">Next attempt {time(m.nextAttemptAt)}</div>
                  )}
                </td>
                <td>{time(m.createdAt)}</td>
                <td>{m.status === 'failed' && manage && <button onClick={() => act(`/integration/outbox/${m.id}/retry`)}>Retry</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="columns">
        <Card title="Business Central API Log">
          <Status {...apiLog} />
          <table className="grid compact">
            <thead><tr><th>Time</th><th>Call</th><th>Status</th><th className="num">ms</th><th>Correlation</th></tr></thead>
            <tbody>
              {apiLog.data?.map((l) => (
                <tr key={l.id}>
                  <td>{time(l.at)}</td>
                  <td className="mono small">
                    {l.direction === 'out' ? '→ ' : ''}{l.method} {l.path}
                    {l.error && <div className="error">{l.error}</div>}
                  </td>
                  <td className={l.status && l.status >= 400 ? 'error' : ''}>{l.status ?? '—'}</td>
                  <td className="num">{l.durationMs}</td>
                  <td className="mono small muted">{l.correlationId?.slice(0, 8)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Webhooks from Business Central">
          {s && !s.webhooks.length && <p className="muted">None yet. BC sends one when its Job Queue invoices a completed job.</p>}
          <ul className="plain">
            {s?.webhooks.map((w, i) => (
              <li key={i}>
                <b>{w.changeType}</b> job {w.jobNo} <span className="muted">received {time(w.receivedAt)}</span>
              </li>
            ))}
          </ul>
          {s && <p className="muted small">Subscription {s.subscription.id?.slice(0, 8) ?? 'not registered'} → {s.subscription.url}</p>}
        </Card>
      </div>
    </>
  );
}
