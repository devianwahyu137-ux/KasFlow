import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

function localAiCopilotDevPlugin(geminiApiKey: string): Plugin {
  return {
    name: 'kasflow-local-ai-copilot-api',
    configureServer(server) {
      if (geminiApiKey && !process.env.GEMINI_API_KEY) {
        process.env.GEMINI_API_KEY = geminiApiKey;
      }

      server.middlewares.use('/api/ai-copilot', async (req, res, next) => {
        try {
          const mod = await server.ssrLoadModule('/api/ai-copilot.ts');
          await mod.handleAiCopilotRequest(req, res);
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [
      react(),
      tailwindcss(),
      localAiCopilotDevPlugin(env.GEMINI_API_KEY ?? ''),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'],
        manifest: {
          name: 'KasFlow - Catatan Keuangan Pribadi',
          short_name: 'KasFlow',
          description: 'Catatan keuangan harian pribadi berestetika neo-banking.',
          theme_color: '#09090B',
          background_color: '#09090B',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          icons: [
            {
              src: '/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: '/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: '/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
            {
              src: '/icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          navigateFallbackDenylist: [/^\/api\//],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.hostname.endsWith('.supabase.co'),
              handler: 'NetworkOnly',
            },
          ],
        },
      }),
    ],
  };
});
