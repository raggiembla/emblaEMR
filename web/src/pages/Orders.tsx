import { useSearchParams } from 'react-router';
import { useApi } from '../api';
import { OrderTable, Status } from '../components';
import type { OrderSummary } from '../types';

export default function Orders() {
  const [params, setParams] = useSearchParams();
  const all = params.get('all') === 'true';
  const { data, error, loading } = useApi<OrderSummary[]>(`/orders?open=${!all}`);

  return (
    <>
      <h1>Orders</h1>
      <div className="toolbar">
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setParams(e.target.checked ? { all: 'true' } : {}, { replace: true })} />
          Include delivered and cancelled
        </label>
        {data && <span className="muted">{data.length} orders</span>}
      </div>
      <Status error={error} loading={loading} />
      {data && (data.length
        ? <OrderTable orders={data} />
        : <p className="muted">No {all ? '' : 'open '}orders. Create one from a patient's chart, under Orders.</p>)}
    </>
  );
}
