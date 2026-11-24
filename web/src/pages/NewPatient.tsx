import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, postJson, useApi } from '../api';
import { Card, Status } from '../components';
import { useSession } from '../session';

// UC-01 Create patient. Laid out like Nymbl's "New Patient Intake". Design and requirements:
// dev/embla/design-dsl/usecases/docs/02-uc01-create-patient.md. Nothing is sent to Business Central.

interface RegistrationOptions {
  branch: { id: string; name: string };
  practitioners: string[];
  defaultPractitioner: string | null;
  payers: string[];
  referralReasons: { code: string; description: string }[];
  genders: string[];
  maritalStatuses: { code: string; label: string }[];
  employment: string[];
  countries: { code: string; name: string }[];
  defaultCountry: string;
  usStates: string[];
  idLabel: string;
}

interface Duplicate { id: string; patientNo: number | null; firstName: string; lastName: string; birthDate: string }

const GENDER_LABEL: Record<string, string> = { F: 'Female', M: 'Male' };
const payerLabel = (p: string) => (p === 'NO_INSURANCE' ? 'No insurance (self-pay)' : p);

const EMPTY = {
  lastName: '', firstName: '', middleName: '', preferredName: '', birthDate: '', gender: '', ssn: '',
  employment: '', maritalStatus: '', primaryPractitioner: '',
  address: '', address2: '', city: '', state: '', zip: '', country: '',
  phoneCell: '', phoneHome: '', phoneWork: '', email: '', hospitalId: '',
  payer: '', referralCode: '',
};

/** Front desk (or CPO) registers a new patient in the signed-in clinic. */
export default function NewPatient() {
  const navigate = useNavigate();
  const { can } = useSession();
  const options = useApi<RegistrationOptions>(can('patients.write') ? '/registration/options' : null);

  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<Duplicate[] | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  if (!can('patients.write')) return <p className="error">Your role cannot register patients.</p>;
  const o = options.data;
  const country = form.country || o?.defaultCountry || '';
  const practitioner = form.primaryPractitioner || o?.defaultPractitioner || '';

  async function save(confirmDuplicate: boolean) {
    setBusy(true);
    setError(null);
    try {
      const created = await postJson<{ id: string }>('/patients', {
        ...form, country, primaryPractitioner: practitioner, confirmDuplicate,
      });
      navigate(`/patients/${created.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setDuplicates((err.body as { duplicates: Duplicate[] }).duplicates);
      } else {
        setError((err as Error).message);
      }
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void save(false);
  }

  return (
    <>
      <h1>New Patient Intake</h1>
      <Status {...options} />
      {o && (
        <form className="order-form intake" onSubmit={submit}>
          <Card>
            <h2>Personal information</h2>
            <div className="fields">
              <label>Last name *
                <input value={form.lastName} onChange={set('lastName')} required maxLength={60} autoFocus />
              </label>
              <label>First name *
                <input value={form.firstName} onChange={set('firstName')} required maxLength={60} />
              </label>
              <label>Date of birth *
                <input type="date" value={form.birthDate} onChange={set('birthDate')} required
                  min="1900-01-01" max={new Date().toISOString().slice(0, 10)} />
              </label>
              <label>Patient primary branch *
                <input value={o.branch.name} readOnly title="Patients belong to the clinic you are signed in to" />
              </label>
              <label>Middle name
                <input value={form.middleName} onChange={set('middleName')} maxLength={60} />
              </label>
              <label>Preferred name
                <input value={form.preferredName} onChange={set('preferredName')} maxLength={60} placeholder="(Optional)" />
              </label>
              <label>Sex *
                <select value={form.gender} onChange={set('gender')} required>
                  <option value="">Select an option</option>
                  {o.genders.map((g) => <option key={g} value={g}>{GENDER_LABEL[g] ?? g}</option>)}
                </select>
              </label>
              <label>{o.idLabel}
                <input value={form.ssn} onChange={set('ssn')} maxLength={20} autoComplete="off"
                  placeholder={o.idLabel === 'SSN' ? '123-45-6789' : ''} />
              </label>
              <label>Employment
                <select value={form.employment} onChange={set('employment')}>
                  <option value="">Select an option</option>
                  {o.employment.map((x) => <option key={x}>{x}</option>)}
                </select>
              </label>
              <label>Marital status
                <select value={form.maritalStatus} onChange={set('maritalStatus')}>
                  <option value="">Select an option</option>
                  {o.maritalStatuses.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
                </select>
              </label>
              <label>Primary practitioner
                <select value={practitioner} onChange={set('primaryPractitioner')}>
                  <option value="">None</option>
                  {o.practitioners.map((x) => <option key={x}>{x}</option>)}
                </select>
              </label>
              <label>Hospital ID
                <input value={form.hospitalId} onChange={set('hospitalId')} maxLength={40} />
              </label>
            </div>
          </Card>

          <Card>
            <h2>Address and contact</h2>
            <div className="fields">
              <label className="wide">Street address
                <input value={form.address} onChange={set('address')} maxLength={100} placeholder="Street" />
              </label>
              <label className="wide">Street address 2
                <input value={form.address2} onChange={set('address2')} maxLength={100} placeholder="Apt. number, suite, etc." />
              </label>
              <label>City
                <input value={form.city} onChange={set('city')} maxLength={60} />
              </label>
              <label>State
                {country === 'US' ? (
                  <select value={form.state} onChange={set('state')}>
                    <option value="">Select a state</option>
                    {o.usStates.map((s) => <option key={s}>{s}</option>)}
                  </select>
                ) : (
                  <input value={form.state} onChange={set('state')} maxLength={30} placeholder="Region" />
                )}
              </label>
              <label>Zip
                <input value={form.zip} onChange={set('zip')} maxLength={12} />
              </label>
              <label>Country
                <select value={country} onChange={(e) => setForm({ ...form, country: e.target.value, state: '' })}>
                  {o.countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              </label>
              <label>Cell phone
                <input type="tel" value={form.phoneCell} onChange={set('phoneCell')} maxLength={25} />
              </label>
              <label>Home phone
                <input type="tel" value={form.phoneHome} onChange={set('phoneHome')} maxLength={25} />
              </label>
              <label>Work phone
                <input type="tel" value={form.phoneWork} onChange={set('phoneWork')} maxLength={25} />
              </label>
              <label>Email address
                <input type="email" value={form.email} onChange={set('email')} maxLength={120} placeholder="example@email.com" />
              </label>
            </div>
          </Card>

          <Card>
            <h2>Insurance and referral</h2>
            <div className="fields">
              <label className="wide">Insurance
                <select value={form.payer} onChange={set('payer')}>
                  <option value="">No insurance (self-pay)</option>
                  {o.payers.filter((p) => p !== 'NO_INSURANCE').map((p) => <option key={p} value={p}>{payerLabel(p)}</option>)}
                </select>
              </label>
              <label className="wide">Referral reason (from the referral letter)
                <select value={form.referralCode} onChange={set('referralCode')}>
                  <option value="">—</option>
                  {o.referralReasons.map((r) => <option key={r.code} value={r.code}>{r.description}</option>)}
                </select>
              </label>
            </div>
          </Card>

          {duplicates && (
            <Card>
              <p className="error"><b>Possible duplicate.</b> This clinic already has a patient with the same name and date of birth:</p>
              <ul>
                {duplicates.map((d) => (
                  <li key={d.id}>
                    <Link to={`/patients/${d.id}`}>#{d.patientNo ?? '—'} {d.lastName}, {d.firstName} ({d.birthDate})</Link>
                  </li>
                ))}
              </ul>
              <div className="actions">
                <button type="button" onClick={() => setDuplicates(null)} disabled={busy}>Go back and check</button>
                <button type="button" className="primary" onClick={() => void save(true)} disabled={busy}>
                  Create a new patient anyway
                </button>
              </div>
            </Card>
          )}

          <div className="actions">
            <span className="muted">Registered in {o.branch.name}. The patient's data stays in this clinic's region.</span>
            <button type="button" onClick={() => navigate('/patients')} disabled={busy}>Cancel</button>
            <button className="primary" disabled={busy || !!duplicates}>Create patient</button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}
    </>
  );
}
