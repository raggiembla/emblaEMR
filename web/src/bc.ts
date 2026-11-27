// Where Business Central's page is: its own port locally, under /bc/ on the hosted demo (Render), where the control
// plane serves it.
export const BC_URL = typeof location !== 'undefined' && location.hostname === 'localhost' ? 'http://localhost:4100' : '/bc/';
