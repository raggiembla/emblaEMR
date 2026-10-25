// SNOMED codes that make a patient interesting for an O&P clinic. Used by the API and by the import.
export const OP_TAGS = {
  amputation: ['161622006', '429280009', '161621004', '698423002'],
  scoliosis: ['203646004'],
  brace_referral: ['737617004'],
};
export const OP_CODES = Object.values(OP_TAGS).flat();
export const tagFor = (code) => Object.keys(OP_TAGS).find((t) => OP_TAGS[t].includes(code));

// Synthea appends digits to names ("Noah480") to keep them unique.
export const cleanName = (s) => (s ?? '').replace(/\d+/g, '').trim();
