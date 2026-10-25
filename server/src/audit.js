// PHI audit log: who looked at or changed which patient's data, when, and whether it was allowed.
// Routes that touch patient data mark the request with `res.locals.audit`; this middleware writes the row
// when the response is finished, so denied (403) and failed requests are logged too.
// The table is append-only: triggers in schema.js reject UPDATE and DELETE.

export function auditMiddleware(db) {
  const insert = db.prepare(
    `INSERT INTO audit_log (at, tenant_id, user_id, user_email, roles, action, resource_type, resource_id, patient_id,
                            method, path, status, outcome, ip, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return (req, res, next) => {
    res.on('finish', () => {
      const a = res.locals.audit;
      if (!a || !req.user) return;
      const outcome = res.statusCode < 400 ? 'allowed' : res.statusCode === 403 ? 'denied' : res.statusCode === 404 ? 'not-found' : 'error';
      insert.run(
        new Date().toISOString(), req.user.tenantId, req.user.id, req.user.email, req.user.roles.join(','),
        a.action ?? (req.method === 'GET' ? 'read' : 'write'), a.resourceType, a.resourceId ?? null, a.patientId ?? null,
        req.method, req.originalUrl, res.statusCode, outcome,
        req.get('x-forwarded-for') ?? req.ip, req.get('x-request-id') ?? null,
      );
    });
    next();
  };
}

/** Marks the request for the audit log. Later calls add to or override earlier ones. */
export const audit = (res, entry) => {
  res.locals.audit = { ...res.locals.audit, ...entry };
};
