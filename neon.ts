import { defineConfig } from '@neon/config/v1';

export default defineConfig({
  auth: true,
  buckets: {
    attachments: {},
  },
  functions: {
    minitrello: {
      name: 'Mini Trello API',
      source: 'backend/index.ts',
      env: {
        APP_ORIGINS: process.env.APP_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173',
        REALTIME_SECRET: {
          value: process.env.NEON_REALTIME_SECRET,
          required: false,
        },
      },
    },
  },
  preview: {
    realtime: {
      allowedOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
    },
  },
});
