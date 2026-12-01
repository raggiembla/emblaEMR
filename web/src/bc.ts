// Where Business Central's page is: its own port locally, under /bc/ on the hosted demo (Render), where the control
// plane serves it.
export const BC_URL = typeof location !== 'undefined' && location.hostname === 'localhost' ? 'http://localhost:4100' : '/bc/';

/** A BC page, e.g. bcPage('purchase-request.html', { job: 'J00012' }). */
export function bcPage(page: string, params: Record<string, string> = {}) {
  const base = BC_URL.endsWith('/') ? BC_URL : `${BC_URL}/`;
  const q = new URLSearchParams(params).toString();
  return `${base}${page}${q ? `?${q}` : ''}`;
}

/** The signed-in user as a BC resource code (Code[20]): the part of the email before @, in capitals. */
export const resourceNo = (email: string) => email.split('@')[0].toUpperCase().slice(0, 20);
