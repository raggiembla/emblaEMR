import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { postJson, useApi } from '../api';
import { Card, Status } from '../components';
import { useSession } from '../session';

interface RegistrationOptions {
  payers: string[];
  referralReasons: { code: string; description: string }[];
  genders: string[];
}

const GENDER_LABEL: Record<string, string> = { F: 'Female', M: 'Male' };
const payerLabel = (p: string) => (p === 'NO_INSURANCE' ? 'No insurance (self-pay)' : p);

/** Front desk (or CPO) registers a new patient in the signed-in clinic. */
export default function NewPatient() {
  const navigate = useNavigate();
  const { can, session } = useSession();
  const options = useApi<RegistrationOptions>(can('patients.write') ? '/registration/options' : null);

  const [form, setForm] = useState({
    firstName: '', lastName: '', birthDate: '', gender: '',
    address: '', city: '', state: '', zip: '', payer: '', referralCode: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  if (!can('patients.write')) return <p className="error">Your role cannot register patients.</p>;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await postJson<{ id: string; mrn: string }>('/patients', {
        ...form,
        payer: form.payer || undefined,
        referralCode: form.referralCode || undefined,
      });
      navigate(`/patients/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <h1>New patient</h1>
      <p className="muted">Registered in {session.tenant.name}. The patient's data is stored in this clinic's region only.</p>
      <Status {...options} />
      {options.data && (
        <Card>
          <form className="order-form" onSubmit={submit}>
            <div className="fields">
              <label>First name
                <input value={form.firstName} onChange={set('firstName')} required maxLength={60} autoFocus />
              </label>
              <label>Last name
                <input value={form.lastName} onChange={set('lastName')} required maxLength={60} />
              </label>
              <label>Date of birth
                <input type="date" value={form.birthDate} onChange={set('birthDate')} required
                  min="1900-01-01" max={new Date().toISOString().slice(0, 10)} />
              </label>
              <label>Sex
                <select value={form.gender} onChange={set('gender')} required>
                  <option value="">—</option>
                  {options.data.genders.map((g) => <option key={g} value={g}>{GENDER_LABEL[g] ?? g}</option>)}
                </select>
              </label>
              <label className="wide">Address
                <input value={form.address} onChange={set('address')} maxLength={100} placeholder="Street and number" />
              </label>
              <label>City
                <input value={form.city} onChange={set('city')} maxLength={60} />
              </label>
              <label>State / region
                <input value={form.state} onChange={set('state')} maxLength={30} />
              </label>
              <label>Postal code
                <input value={form.zip} onChange={set('zip')} maxLength={12} />
              </label>
              <label>Insurance
                <select value={form.payer} onChange={set('payer')}>
                  <option value="">No insurance (self-pay)</option>
                  {options.data.payers.filter((p) => p !== 'NO_INSURANCE').map((p) => <option key={p} value={p}>{payerLabel(p)}</option>)}
                </select>
              </label>
              <label className="wide">Referral reason (from the referral letter)
                <select value={form.referralCode} onChange={set('referralCode')}>
                  <option value="">—</option>
                  {options.data.referralReasons.map((r) => <option key={r.code} value={r.code}>{r.description}</option>)}
                </select>
              </label>
            </div>
            <div className="actions">
              <button type="button" onClick={() => navigate('/patients')} disabled={busy}>Cancel</button>
              <button className="primary" disabled={busy}>Register patient</button>
            </div>
            {error && <p className="error">{error}</p>}
          </form>
        </Card>
      )}
    </>
  );
}
