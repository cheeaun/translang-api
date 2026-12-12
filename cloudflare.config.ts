import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'translang-api',
    compatibilityDate: '2026-12-11',
    entrypoint: 'main.js',
    domains: ['translang.phanpy.social'],
    workersDev: true,
    cache: {
      enabled: true,
      crossVersionCache: true,
    },
  },
});
