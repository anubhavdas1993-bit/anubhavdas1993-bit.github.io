# Anubhav Das — portfolio

The personal site of Anubhav Das, climate-tech investor and deep-tech operator.
A bespoke, motion-rich portfolio built as a static site and hosted free on GitHub Pages.

**Live:** https://anubhavdas1993-bit.github.io

## Two design worlds

The site currently runs the **C2** design system: dark cinematic, aurora teal `#8BE8D2`,
Cormorant Garamond, sharp corners, a generative particle field behind everything.
It covers the homepage, The Road, and the crisis-surcharge article.

The earlier **warm amber** world (Fraunces, `#F5A623`, `src/styles/global.css`) still
backs the 404 and the Markdown writing posts. The two do not share a layout: C2 pages
use `src/layouts/C2.astro`, amber pages use `src/layouts/Base.astro`.

The C2 pages are ported verbatim from the standalone prototypes in the portfolio
workshop repo. Their markup, CSS and page scripts are the prototype's, so the two
stay diffable; only the head, the fonts and script dependency loading are Astro's.

## Editing the site (no coding)

To add a Markdown blog post, see **[docs/CONTENT-EDITING.md](docs/CONTENT-EDITING.md)** —
a plain-English guide. In short: edit a text file on GitHub, commit, and the site republishes
itself in about two minutes. Note that the C2 pages are hand-authored, not Markdown: editing
those means editing the `.astro` file (or the prototype, then re-porting).

## Tech

- **[Astro](https://astro.build)** static site (GSAP + Lenis for the motion, bundled from npm)
- Self-hosted fonts (Cormorant Garamond, Fraunces, JetBrains Mono), optimized WebP imagery
- No third-party CDN at runtime: no external fonts, scripts or trackers
- Markdown collections under `src/content/`
- Auto-deployed to GitHub Pages via GitHub Actions (`.github/workflows/deploy.yml`)

## Local development

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # output to dist/
```

## Structure

```
src/
  pages/        index (C2 homepage), the-road, writing/crisis-surcharge,
                writing/[...slug] (Markdown posts), 404
  components/   SiteNav, SiteFooter — amber world only
  content/      experience/ and writing/ — the editable Markdown
  layouts/      C2.astro (C2 pages), Base.astro (amber pages)
  styles/       global.css — the amber design tokens + base
public/         images, favicon, résumé PDF, robots.txt
docs/           PRODUCT.md, DESIGN.md (design system), CONTENT-EDITING.md
```

`/work`, `/writing` and `/contact` are now redirects into the homepage sections
(`astro.config.mjs`), since C2 folded them into one page. Old links still resolve.
