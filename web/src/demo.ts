// Show-off for demos: what to pick pulses, shimmers and wears a "Demo pick" badge.
// Switched in the code on request ("demo on" / "demo off"); reload the page after.
export const DEMO_ON: boolean = false;

/** The demo user to sign in as: the Boston CPO, who can register patients, create cases and see BC jobs. */
export const DEMO_USER = 'cpo@boston.example';

/** The patient to open: #109 Lucie Davis (Boston), three delivered cases with BC jobs, many visits, O&P referral. */
export const DEMO_PATIENT_NO = 109;

export const demoUser = (): string | null => (DEMO_ON ? DEMO_USER : null);
export const demoPatientNo = (): number | null => (DEMO_ON ? DEMO_PATIENT_NO : null);
