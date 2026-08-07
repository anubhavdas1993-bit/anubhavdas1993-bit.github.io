import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Hosting: root user page — repo `anubhavdas1993-bit.github.io`, served at root.
export default defineConfig({
  site: 'https://anubhavdas1993-bit.github.io',
  base: '/',
  output: 'static',

  // `/` is ONE FALL, which is not an Astro route: it is 51 sealed files dropped into
  // public/ by the piece's own tools/deploy_site.py, and Astro copies public/ verbatim
  // without ever knowing what it is. That is deliberate — the piece's whole determinism
  // argument is that nothing rewrites its bytes — but it means the sitemap integration
  // cannot see the site's most important page, because it enumerates ROUTES and there is
  // no route there. customPages says it out loud.
  integrations: [
    sitemap({
      customPages: ['https://anubhavdas1993-bit.github.io/'],
    }),
  ],

  // The C2 homepage folded Work, Writing and Contact into sections of one page. It used
  // to be that page, at `/`. It is now `/about`, because ONE FALL took the front door and
  // the piece's own closing links point at about / writing / contact — so /about is both
  // where the portfolio lives and where the film sends people.
  //
  // These three therefore had to move with it. Left pointing at `/#systems` and friends
  // they would land on the film, and the film reads `#` as a year deep link (`#2019`);
  // `#writing` is not a year. That is three dead exits in the one frame a reader rests
  // on, which is the same defect S9 fixed and would have been re-shipped on the real
  // domain.
  redirects: {
    '/work': '/about#systems',
    '/writing': '/about#writing',
    '/contact': '/about#contact',
    // the essay's slug lost its date prefix when it got a card on the homepage
    '/writing/2026-06-energy-sovereignty': '/writing/energy-sovereignty',
  },
});
