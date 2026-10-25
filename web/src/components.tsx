import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { STATUS_LABEL, TAG_LABEL, TYPE_LABEL, date } from './format';
import type { OrderStatus, OrderSummary, Tag } from './types';

export function MessagePill({ status }: { status: 'pending' | 'sent' | 'failed' }) {
  return <span className={`pill pill-msg-${status}`}>{status}</span>;
}

export function StatusPill({ status }: { status: OrderStatus }) {
  return <span className={`pill pill-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function OrderTable({ orders, showPatient = true }: { orders: OrderSummary[]; showPatient?: boolean }) {
  const navigate = useNavigate();
  return (
    <table className="grid clickable">
      <thead>
        <tr>
          <th>Order</th>{showPatient && <th>Patient</th>}<th>Type</th><th>Diagnosis</th>
          <th>Practitioner</th><th>Status</th><th>Created</th><th>Updated</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((o) => (
          <tr key={o.id} onClick={() => navigate(`/orders/${o.id}`)}>
            <td className="mono">{o.orderNo}</td>
            {showPatient && <td><strong>{o.patientName}</strong></td>}
            <td>{TYPE_LABEL[o.type]}{o.side && <span className="muted"> · {o.side}</span>}</td>
            <td>{o.diagnosis}</td>
            <td>{o.practitioner}</td>
            <td><StatusPill status={o.status} /></td>
            <td>{date(o.createdAt)}</td>
            <td>{date(o.updatedAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Tags({ tags }: { tags: (Tag | null)[] }) {
  return (
    <>
      {tags.filter((t): t is Tag => !!t).map((t) => (
        <span key={t} className={`tag tag-${t}`}>{TAG_LABEL[t]}</span>
      ))}
    </>
  );
}

export function Status({ error, loading }: { error: string | null; loading: boolean }) {
  if (error) return <p className="error">Could not load data: {error}. Is the API running on port 4000?</p>;
  if (loading) return <p className="muted">Loading…</p>;
  return null;
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="card">
      {title && <h3>{title}</h3>}
      {children}
    </section>
  );
}
