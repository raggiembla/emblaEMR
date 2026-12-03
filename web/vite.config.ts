import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    // The Demo steps dialog imports ../docs/WALKTHROUGH-purchasing.md (?raw), outside this folder.
    fs: { allow: ['..'] },
    // Everything goes to the control plane, which routes /api and /fhir to the right region.
    proxy: { '/api': 'http://localhost:4000', '/fhir': 'http://localhost:4000', '/.well-known': 'http://localhost:4000' },
  },
});
