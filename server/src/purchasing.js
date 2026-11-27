// UC-05 Purchase order (Nymbl mock-up: Purchasing → New Purchase Order, All Purchase Orders, Vendors). 25.11.2026.
// The clinic creates the purchase order here; integration.js sends its lines to BC's Order Item Request API and reads the
// Order Status back. No purchasing web app in between. View: orders.read; create: orders.write (CPO).
import { randomUUID } from 'node:crypto';
import { audit } from './audit.js';
import { requirePermission } from './auth.js';
import { PO_LINE_TYPES, PO_MANUAL_STATUSES } from './schema.js';
import { cleanName } from './op.js';

const UNITS = ['EA', 'PR', 'BX', 'KT'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const money = (v) => {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0 || n > 1e7) throw new HttpError(400, 'Amounts must be 0 or more');
  return Math.round(n * 100) / 100;
};
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '') || null;

export function registerPurchasingRoutes(app, db) {
  const route = (handler) => (req, res) => {
    try {
      res.status(req.method === 'POST' ? 201 : 200).json(handler(req, res));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  const lineTotal = (l) => Math.round(((l.pur_price - l.discount) * l.qty + l.additional + l.sales_tax + l.shipping) * 100) / 100;

  function poJson(po, withLines) {
    const lines = db.prepare(
      `SELECT l.*, p.FIRST AS first, p.LAST AS last, d.patient_no, o.order_no FROM purchase_order_lines l
       LEFT JOIN patients p ON p.Id = l.patient_id LEFT JOIN patient_details d ON d.patient_id = l.patient_id
       LEFT JOIN orders o ON o.id = l.order_id WHERE l.po_id = ? ORDER BY l.line_no`,
    ).all(po.id);
    const itemsSubtotal = Math.round(lines.reduce((s, l) => s + lineTotal(l), 0) * 100) / 100;
    const grandTotal = Math.round((itemsSubtotal - po.discount + po.add_charges + po.restocking + po.sales_tax + po.shipping) * 100) / 100;
    const counts = (s) => lines.filter((l) => l.bc_status === s).length;
    return {
      id: po.id, poNo: po.po_no, reference: po.reference, dateOrdered: po.date_ordered, dateExpected: po.date_expected,
      manualStatus: po.manual_status, deliveryLocation: po.delivery_location, createdAt: po.created_at, createdBy: po.created_by,
      vendors: [...new Set(lines.map((l) => l.vendor).filter(Boolean))],
      lineCount: lines.length, itemsSubtotal, grandTotal,
      totals: { discount: po.discount, addCharges: po.add_charges, restocking: po.restocking, salesTax: po.sales_tax, shipping: po.shipping },
      bc: {
        status: po.bc_status, state: po.bc_state, error: po.bc_error, attempts: po.bc_attempts, syncedAt: po.bc_synced_at,
        ordered: counts('Ordered'), pendingApproval: counts('Pending Approval'), rejected: counts('Rejected'), received: counts('Received'),
      },
      // What the All Purchase Orders search panel filters on (Nymbl: part number, patient, serial, RMA, practitioner...).
      ...(!withLines && {
        find: {
          itemNos: [...new Set(lines.map((l) => l.item_no))],
          manufacturers: [...new Set(lines.map((l) => l.manufacturer).filter(Boolean))],
          practitioners: [...new Set(lines.map((l) => l.practitioner).filter(Boolean))],
          serials: lines.map((l) => l.serial_no).filter(Boolean),
          rmas: lines.map((l) => l.rma).filter(Boolean),
          patients: [...new Set(lines.filter((l) => l.patient_id).map((l) => `#${l.patient_no ?? ''} ${cleanName(l.first)} ${cleanName(l.last)}`))],
          bcPoNos: [...new Set(lines.map((l) => l.bc_po_no).filter(Boolean))],
          stockOnly: lines.every((l) => !l.patient_id),
        },
      }),
      ...(withLines && {
        attn: po.attn, street: po.street, city: po.city, state: po.state, zip: po.zip, country: po.country, notes: po.notes,
        lines: lines.map((l) => ({
          id: l.id, lineNo: l.line_no, patientId: l.patient_id,
          patient: l.patient_id ? `# ${l.patient_no ?? '—'} | ${cleanName(l.last)}, ${cleanName(l.first)}` : null,
          orderId: l.order_id, rxNo: l.order_no ?? null, branch: l.branch, practitioner: l.practitioner,
          itemNo: l.item_no, description: l.description, category: l.category, unit: l.unit, listPrice: l.list_price,
          discount: l.discount, purPrice: l.pur_price, quantity: l.qty, patientSalePrice: l.patient_sale_price,
          manufacturer: l.manufacturer, vendor: l.vendor, vendorPhone: l.vendor_phone, serialNo: l.serial_no, type: l.type,
          oneTime: !!l.one_time, split: !!l.split, rma: l.rma, additional: l.additional, salesTax: l.sales_tax, shipping: l.shipping,
          comments: l.comments, warranty: l.warranty, total: lineTotal(l),
          bc: { status: l.bc_status, poNo: l.bc_po_no, reason: l.bc_reason },
        })),
      }),
    };
  }

  const own = (id, tenantId) => {
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(id, tenantId);
    if (!po) throw new HttpError(404, 'Purchase order not found');
    return po;
  };

  app.get('/api/purchasing/options', requirePermission('orders.read'), route((req) => {
    const practitioners = db.prepare(
      'SELECT DISTINCT primary_practitioner AS v FROM patient_details WHERE primary_branch = ? AND primary_practitioner IS NOT NULL',
    ).all(req.user.tenantId).map((r) => r.v);
    if (req.user.roles?.includes('cpo') && req.user.name) practitioners.push(req.user.name);
    return {
      branch: { id: req.user.tenantId, name: req.user.tenantName },
      practitioners: [...new Set(practitioners)].sort(),
      defaultPractitioner: req.user.roles?.includes('cpo') ? req.user.name : null,
      units: UNITS, types: PO_LINE_TYPES, manualStatuses: PO_MANUAL_STATUSES,
    };
  }));

  app.get('/api/purchase-orders', requirePermission('orders.read'), route((req, res) => {
    audit(res, { resourceType: 'PurchaseOrder', action: 'search' });
    return db.prepare('SELECT * FROM purchase_orders WHERE tenant_id = ? ORDER BY created_at DESC').all(req.user.tenantId)
      .map((po) => poJson(po, false));
  }));

  app.get('/api/purchase-orders/:id', requirePermission('orders.read'), route((req, res) => {
    const po = own(req.params.id, req.user.tenantId);
    audit(res, { resourceType: 'PurchaseOrder', action: 'read', resourceId: po.id });
    return poJson(po, true);
  }));

  // Save = create the purchase order and queue it for BC (unless it is put on hold or cancelled).
  app.post('/api/purchase-orders', requirePermission('orders.write'), route((req, res) => {
    const b = req.body ?? {};
    const lines = Array.isArray(b.lines) ? b.lines : [];
    if (!lines.length) throw new HttpError(400, 'Add at least one line item');
    if (lines.length > 50) throw new HttpError(400, 'At most 50 lines per purchase order');
    for (const d of [b.dateOrdered, b.dateExpected]) if (d && !DATE.test(d)) throw new HttpError(400, 'Dates must be YYYY-MM-DD');
    const manual = PO_MANUAL_STATUSES.includes(b.manualStatus) ? b.manualStatus : 'open';
    const item = db.prepare('SELECT * FROM catalog_items WHERE item_no = ?');
    const checked = lines.map((l, i) => {
      const n = i + 1;
      const it = item.get(l.itemNo ?? '');
      if (!it) throw new HttpError(400, `Line ${n}: item is required (pick one from the catalogue)`);
      if (!Number.isInteger(l.quantity) || l.quantity < 1) throw new HttpError(400, `Line ${n}: quantity is required`);
      if (l.branch && l.branch !== req.user.tenantId) throw new HttpError(400, `Line ${n}: branch must be ${req.user.tenantName}`);
      if (l.patientId && !db.prepare('SELECT 1 FROM patients WHERE Id = ? AND TENANT = ?').get(l.patientId, req.user.tenantId)) {
        throw new HttpError(400, `Line ${n}: the patient is not in this clinic`);
      }
      if (l.orderId && !db.prepare('SELECT 1 FROM orders WHERE id = ? AND patient_id = ?').get(l.orderId, l.patientId ?? '')) {
        throw new HttpError(400, `Line ${n}: the prescription does not belong to the patient`);
      }
      const unit = UNITS.includes(l.unit) ? l.unit : 'EA';
      const purPrice = l.purPrice === undefined || l.purPrice === '' ? it.unit_cost ?? it.unit_price : money(l.purPrice);
      return {
        patient_id: l.patientId || null, order_id: l.orderId || null, branch: req.user.tenantId, practitioner: text(l.practitioner, 80),
        item_no: it.item_no, description: it.name, category: it.category, unit,
        list_price: it.unit_cost ?? it.unit_price, discount: money(l.discount), pur_price: purPrice, qty: l.quantity,
        patient_sale_price: l.patientSalePrice === undefined || l.patientSalePrice === '' ? it.unit_price : money(l.patientSalePrice),
        manufacturer: it.manufacturer, vendor: it.vendor, vendor_phone: it.vendor_phone, serial_no: text(l.serialNo, 40),
        type: PO_LINE_TYPES.includes(l.type) ? l.type : l.patientId ? 'Patient' : 'Stock',
        one_time: l.oneTime ? 1 : 0, split: l.split ? 1 : 0, rma: text(l.rma, 40),
        additional: money(l.additional), sales_tax: money(l.salesTax), shipping: money(l.shipping),
        comments: text(l.comments, 500), warranty: text(l.warranty, 500),
      };
    });
    const id = randomUUID();
    const ts = new Date().toISOString();
    const poNo = `EPO-${String((db.prepare('SELECT COUNT(*) AS n FROM purchase_orders').get().n ?? 0) + 1).padStart(5, '0')}`;
    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO purchase_orders (id, tenant_id, po_no, reference, date_ordered, date_expected, manual_status, delivery_location,
           attn, street, city, state, zip, country, notes, discount, add_charges, restocking, sales_tax, shipping, created_at, created_by, bc_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, req.user.tenantId, poNo, text(b.reference, 60), b.dateOrdered || ts.slice(0, 10), b.dateExpected || null, manual,
        req.user.tenantName, text(b.attn, 80), text(b.street), text(b.city, 60), text(b.state, 30), text(b.zip, 12), text(b.country, 2) ?? 'US',
        text(b.notes, 1000), money(b.discount), money(b.addCharges), money(b.restocking), money(b.salesTax), money(b.shipping), ts,
        req.user.email, manual === 'open' ? 'pending' : 'not_sent');
      const add = db.prepare(
        `INSERT INTO purchase_order_lines (po_id, line_no, ${Object.keys(checked[0]).join(', ')})
         VALUES (?, ?, ${Object.keys(checked[0]).map(() => '?').join(', ')})`,
      );
      checked.forEach((l, i) => add.run(id, i + 1, ...Object.values(l)));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    audit(res, { resourceType: 'PurchaseOrder', action: 'create', resourceId: id });
    return poJson(own(id, req.user.tenantId), true);
  }));

  // Send a PO that failed, or that was on hold, to BC (again).
  app.post('/api/purchase-orders/:id/send', requirePermission('orders.write'), route((req, res) => {
    const po = own(req.params.id, req.user.tenantId);
    if (po.bc_status === 'sent') throw new HttpError(409, 'Already in Business Central');
    if (po.manual_status === 'cancelled') throw new HttpError(409, 'A cancelled purchase order is not sent');
    db.prepare("UPDATE purchase_orders SET bc_status = 'pending', manual_status = 'open', bc_attempts = 0, bc_next_at = NULL WHERE id = ?").run(po.id);
    audit(res, { resourceType: 'PurchaseOrder', action: 'update', resourceId: po.id });
    return poJson(own(po.id, req.user.tenantId), true);
  }));

  // Vendors: from BC's item list (vendor master data comes from Profisee into BC).
  app.get('/api/vendors', requirePermission('orders.read'), route(() =>
    db.prepare(
      `SELECT vendor AS name, vendor_phone AS phone, manufacturer, COUNT(*) AS items, GROUP_CONCAT(DISTINCT category) AS categories
       FROM catalog_items WHERE vendor IS NOT NULL GROUP BY vendor, vendor_phone, manufacturer ORDER BY vendor`,
    ).all()));
}
