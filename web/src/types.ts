export type Tag = 'amputation' | 'scoliosis' | 'brace_referral';

export interface PatientSummary {
  id: string;
  patientNo: number | null;
  mrn: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  birthDate: string;
  deathDate: string | null;
  age: number;
  gender: 'M' | 'F';
  city: string;
  state: string;
  phone: string | null;
  primaryBranch: string;
  primaryPractitioner: string | null;
  status: 'active' | 'inactive';
  tags: Tag[];
  encounterCount: number;
  lastVisit: string | null;
}

export interface Patient extends PatientSummary {
  middleName: string | null;
  address: string;
  maritalStatus: string | null;
  ssn: string | null;
  employment: string | null;
  phones: { cell: string | null; home: string | null; work: string | null };
  email: string | null;
  hospitalId: string | null;
  race: string;
  ethnicity: string;
  insurance: string;
}

export interface Encounter {
  id: string;
  start: string;
  stop: string;
  class: string;
  description: string;
  reason: string;
  organization: string | null;
  provider: string | null;
}

export interface Condition {
  onset: string;
  resolved: string | null;
  active: boolean;
  code: string;
  description: string;
  tag: Tag | null;
}

export interface Procedure {
  date: string;
  code: string;
  description: string;
  cost: number | null;
  reason: string;
  tag: Tag | null;
}

export interface Observation {
  date: string;
  category: string;
  code: string;
  description: string;
  value: string;
  units: string;
}

export interface BillingLine {
  encounterId: string;
  date: string;
  description: string;
  payer: string | null;
  billed: number;
  insurancePaid: number;
  patientResponsibility: number;
}

export interface Billing {
  totals: { billed: number; insurancePaid: number; patientResponsibility: number };
  lines: BillingLine[];
}

export interface Stats {
  patients: number;
  opPatients: number;
  encounters: number;
  totalBilled: number;
  insurancePaid: number;
  openOrders: number;
}

export type OrderType = 'prosthesis' | 'orthosis';
export type OrderStatus = 'referral' | 'evaluation' | 'measurement' | 'fabrication' | 'fitting' | 'delivered' | 'cancelled';

export interface CatalogItem {
  itemNo: string;
  name: string;
  category: string;
  type: OrderType;
  hcpcs: string;
  unitPrice: number;
  inventory: number | null;
  tracking: 'serial' | 'none' | null;
  /** 'hcpcs' = a billing code from BC (billed to the payer, no stock); 'item' = a finished good from stock. */
  kind?: 'hcpcs' | 'item';
}

export interface OrderSummary {
  id: string;
  orderNo: string;
  patientId: string;
  patientName: string;
  type: OrderType;
  side: string | null;
  diagnosisCode: string | null;
  diagnosis: string | null;
  practitioner: string | null;
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OrderItem {
  id: number;
  itemNo: string;
  name: string;
  hcpcs: string;
  category: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  /** 'serial': one serial number per unit is recorded at delivery (UC-04). */
  tracking: string;
  serials: string[];
}

export interface OrderEvent {
  id: number;
  at: string;
  type: 'created' | 'status' | 'measurement' | 'erp';
  status: OrderStatus | null;
  note: string | null;
  actor: string | null;
}

export interface Order extends OrderSummary {
  notes: string | null;
  payer: string;
  items: OrderItem[];
  financials: { total: number; insuranceEstimate: number; patientEstimate: number; insuranceShare: number };
  measurements: { id: number; name: string; value: string; unit: string | null; measuredAt: string }[];
  events: OrderEvent[];
  erp: { jobNo: string | null; messages: OutboxMessage[] };
}

// ---- Integration with Business Central (phase 3) ----

export interface OutboxMessage {
  id: number;
  orderId: string;
  orderNo: string;
  kind: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  result: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface IntegrationStatus {
  gateway: { url: string; ok: boolean; error: string | null };
  bc: { ok: boolean; error: string | null; failureRate: number | null };
  catalog: { syncedAt: string | null; error: string | null; items: number };
  subscription: { id: string | null; url: string | null };
  residency: { region: string; regionName: string; sendsPatientData: boolean; policy: string };
  outbox: { pending: number; failed: number; sent: number };
  webhooks: { changeType: string; jobNo: string; externalId: string; at: string; receivedAt: string }[];
}

export interface BcApiLogEntry {
  id: number;
  at: string;
  direction: 'in' | 'out';
  method: string;
  path: string;
  status: number | null;
  correlationId: string | null;
  consumer: string | null;
  durationMs: number;
  error: string | null;
}

export interface BcJob {
  no: string;
  externalId: string;
  customerNo: string;
  description: string;
  jobTemplate: string;
  status: 'Open' | 'Completed' | 'Invoiced';
  // UC-03 link fields: which EMR, its patient ID and case number, and the clinic's BC location.
  sourceType: string | null;
  emrPatientId: string | null;
  emrCaseNo: string | null;
  locationCode: string | null;
  itemUsage: { id: number; itemNo: string; description: string; quantity: number; unitPrice: number; amount: number; serialNo: string | null; lotNo?: string | null; source?: string }[];
  // Jakob's spec jobs (CreateUpdateJob, 1.12.2026)
  api?: 'v1' | 'v2';
  resourceNo?: string | null;
  reimbursementLines?: { type: string; code: string; description: string | null; quantity: number; unitPrice: number; lineAmount: number; calls: number }[];
  amounts?: { total: number; reimbursement: number; coPayment: number; emr: number | null; difference: number | null };
  payments?: { entryNo: number; paymentAmount: number; paymentDate: string; paymentMethod: string }[];
  planningLines: { id: number; lineType: string; billTo: string; amount: number; invoiceNo: string | null }[];
  invoices: { no: string; billTo: string; amount: number; postedAt: string }[];
  totals: { usage: number; billable: number; invoiced: number };
}

// ---- Sign-in, tenancy and audit (phase 4) ----

export type Region = 'us' | 'eu' | 'au';

export interface Membership {
  tenantId: string;
  tenantName: string;
  region: Region;
  roles: string[];
}

export interface Session {
  token: string;
  expiresIn: number;
  user: { id: string; email: string; name: string };
  tenant: { id: string; name: string; region: Region; regionName: string; policy: string };
  roles: string[];
  roleLabels: string[];
  permissions: string[];
  memberships: Membership[];
}

export interface DemoUser {
  email: string;
  name: string;
  memberships: Membership[];
}

export interface ClinicUser {
  email: string;
  name: string;
  roles: string[];
}

export interface AuditEntry {
  id: number;
  at: string;
  userEmail: string;
  roles: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  patientMrn: string | null;
  method: string;
  path: string;
  status: number;
  outcome: 'allowed' | 'denied' | 'not-found' | 'error';
  ip: string | null;
  requestId: string | null;
}
