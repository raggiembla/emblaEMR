// UC-05 Purchase order: shapes shared by the purchasing pages.

export interface CatalogItem {
  itemNo: string;
  name: string;
  category: string;
  type: string;
  hcpcs: string;
  unitPrice: number;
  inventory: number;
  tracking: string;
  vendor: string | null;
  vendorPhone: string | null;
  manufacturer: string | null;
  unitCost: number | null;
}

export interface PurchasingOptions {
  branch: { id: string; name: string };
  practitioners: string[];
  defaultPractitioner: string | null;
  units: string[];
  types: string[];
  manualStatuses: string[];
}

export type LineBcStatus = 'Ordered' | 'Pending Approval' | 'Rejected' | 'Received' | null;

export interface PoLine {
  id: number;
  lineNo: number;
  patientId: string | null;
  patient: string | null;
  orderId: string | null;
  rxNo: string | null;
  branch: string;
  practitioner: string | null;
  itemNo: string;
  description: string;
  category: string;
  unit: string;
  listPrice: number;
  discount: number;
  purPrice: number;
  quantity: number;
  patientSalePrice: number | null;
  manufacturer: string | null;
  vendor: string | null;
  vendorPhone: string | null;
  serialNo: string | null;
  type: string;
  oneTime: boolean;
  split: boolean;
  rma: string | null;
  additional: number;
  salesTax: number;
  shipping: number;
  comments: string | null;
  warranty: string | null;
  total: number;
  bc: { status: LineBcStatus; poNo: string | null; reason: string | null };
}

export interface PurchaseOrder {
  id: string;
  poNo: string;
  reference: string | null;
  dateOrdered: string | null;
  dateExpected: string | null;
  manualStatus: 'open' | 'on_hold' | 'cancelled';
  deliveryLocation: string | null;
  createdAt: string;
  createdBy: string | null;
  vendors: string[];
  lineCount: number;
  itemsSubtotal: number;
  grandTotal: number;
  totals: { discount: number; addCharges: number; restocking: number; salesTax: number; shipping: number };
  bc: {
    status: 'pending' | 'sent' | 'failed' | 'not_sent';
    state: string | null;
    error: string | null;
    attempts: number;
    syncedAt: string | null;
    ordered: number;
    pendingApproval: number;
    rejected: number;
    received: number;
  };
  /** List only: what the search panel filters on. */
  find?: {
    itemNos: string[];
    manufacturers: string[];
    practitioners: string[];
    serials: string[];
    rmas: string[];
    patients: string[];
    bcPoNos: string[];
    stockOnly: boolean;
  };
  attn?: string | null;
  street?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
  notes?: string | null;
  lines?: PoLine[];
}

export const MANUAL_LABEL: Record<string, string> = { open: 'Open', on_hold: 'On Hold', cancelled: 'Cancelled' };

/** One word for where the PO stands in Business Central. */
export function bcLabel(po: PurchaseOrder): { text: string; cls: string } {
  if (po.bc.status === 'not_sent') return { text: po.manualStatus === 'cancelled' ? 'Cancelled, not sent' : 'On hold, not sent', cls: 'po-muted' };
  if (po.bc.status === 'pending') return { text: po.bc.error ? `Waiting to send (${po.bc.error})` : 'Sending to BC…', cls: 'po-pending' };
  if (po.bc.status === 'failed') return { text: `Not accepted by BC: ${po.bc.error ?? ''}`, cls: 'po-failed' };
  const s = po.bc.state ?? 'Ordered';
  return { text: s, cls: s === 'Received' ? 'po-received' : s === 'Pending Approval' ? 'po-approval' : s === 'Rejected' ? 'po-failed' : 'po-ordered' };
}
