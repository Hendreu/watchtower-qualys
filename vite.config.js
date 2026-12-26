import react from '@vitejs/plugin-react';

export default {
  plugins: [react()],
  // `npm run dev` serves only the screen: the API comes from server/index.js, started by dev.js.
  // No changeOrigin: the server compares Host with Origin to refuse cross-site requests.
  server: { proxy: { '/api': { target: 'http://127.0.0.1:3000' } } },
};
