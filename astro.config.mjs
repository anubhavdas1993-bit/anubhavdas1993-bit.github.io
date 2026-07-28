import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Hosting: root user page — repo `anubhavdas1993-bit.github.io`, served at root.
export default defineConfig({
  site: 'https://anubhavdas1993-bit.github.io',
  base: '/',
  output: 'static',
  integrations: [sitemap()],

  // The C2 homepage folded Work, Writing and Contact into sections of one page.
  // The old standalone routes stay alive as redirects so nothing already linked
  // or indexed lands on a 404.
  redirects: {
    '/work': '/#systems',
    '/writing': '/#writing',
    '/contact': '/#contact',
    // the essay's slug lost its date prefix when it got a card on the homepage
    '/writing/2026-06-energy-sovereignty': '/writing/energy-sovereignty',
  },
});
