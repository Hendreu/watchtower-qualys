import react from '@vitejs/plugin-react';

export default {
  plugins: [react()],
  // `npm run dev` serves only the screen: the API comes from the chat container.
  // No changeOrigin: the server compares Host with Origin to refuse cross-site requests.
  server: { proxy: { '/api': { target: `http://127.0.0.1:${process.env.CHAT_PORT ?? 18081}` } } },
};
