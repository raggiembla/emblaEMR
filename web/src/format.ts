import type { OrderStatus, OrderType, Tag } from './types';

export const date = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '—');

export const dateTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export const money = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export const TAG_LABEL: Record<Tag, string> = {
  amputation: 'Amputation',
  scoliosis: 'Scoliosis',
  brace_referral: 'Brace referral',
};

// Mirrors ORDER_STATUSES in server/src/schema.js.
export const ORDER_FLOW: OrderStatus[] = ['referral', 'evaluation', 'measurement', 'fabrication', 'fitting', 'delivered'];

export const STATUS_LABEL: Record<OrderStatus, string> = {
  referral: 'Referral',
  evaluation: 'Evaluation',
  measurement: 'Measurement',
  fabrication: 'Fabrication',
  fitting: 'Fitting',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export const TYPE_LABEL: Record<OrderType, string> = {
  prosthesis: 'Prosthesis',
  orthosis: 'Orthosis',
};

// Outbox message kinds, named after the Business Central APIs they call (Clinics Template C4 model).
export const MESSAGE_LABEL: Record<string, string> = {
  'customer.create': 'Create Customer',
  'job.create': 'Create Job',
  'job.itemUsage': 'Post Item To Job',
  'job.reimbursement': 'Job Reimbursement',
  'job.coPayment': 'Co-Payment Invoice',
  'job.complete': 'Complete Job',
  // Jakob's EMR API spec (1.12.2026)
  'job.createUpdate': 'CreateUpdateJob',
  'job.addReimbursement': 'AddJobReimbursement',
  'job.coPaymentInvoice': 'CreateCoPaymentInvoice',
  'job.customerPayment': 'CreatesCustomerPayment',
};

export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB');

export const REGION_LABEL: Record<string, string> = { us: 'US', eu: 'EU', au: 'AU' };
