import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The site is fully static. Everything a deployment needs to know is baked in at build time from:
 *   1. apps/site/site.config.json (committed, empty placeholders),
 *   2. the demo contract deployment (incoming/ps2-project/deployments/sepolia.json, written by the
 *      "Deploy demo contracts to Sepolia" workflow), or SITE_DEMO_DEPLOYMENT for a local chain,
 *   3. SITE_* environment variables, which GitHub Actions fills from repository variables, or a
 *      gitignored apps/site/.env.local for local development.
 */
const root = __dirname;
const repoRoot = resolve(root, '../..');
const base = JSON.parse(readFileSync(resolve(root, 'site.config.json'), 'utf8'));
// apps/site/.env.local is for the dev server only; production builds take SITE_* from the
// environment (GitHub Actions) so a developer's local settings can never leak into a release.
const isDevServer = !process.argv.includes('build');
const env: Record<string, string | undefined> = { ...(isDevServer ? loadEnv('development', root, 'SITE_') : {}), ...process.env };

function readJson(path: string) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

const deploymentPath = env.SITE_DEMO_DEPLOYMENT
  ? resolve(repoRoot, env.SITE_DEMO_DEPLOYMENT)
  : resolve(repoRoot, 'incoming/ps2-project/deployments/sepolia.json');
const deployment = readJson(deploymentPath);

const demo = { ...base.demo, contracts: { ...base.demo.contracts } };
if (deployment) {
  demo.chainId = deployment.chainId ?? demo.chainId;
  if (deployment.chainId === 31337) {
    demo.chainName = 'Local Anvil';
    demo.explorerUrl = '';
    demo.faucetUrl = '';
  }
  demo.rpcUrl = deployment.rpcUrl ?? demo.rpcUrl;
  demo.attacker = deployment.attacker ?? demo.attacker;
  // Seeded by scripts/seed-showcase.ts on Sepolia; the local demo's seeded wallet otherwise.
  demo.showcaseAccount = deployment.showcase?.account ?? deployment.testWallet ?? demo.showcaseAccount;
  for (const key of Object.keys(demo.contracts)) demo.contracts[key] = deployment.contracts?.[key] ?? demo.contracts[key];
}

/** Public URL of the deployed site, ending in "/" (GitHub Actions passes the Pages URL); empty locally. */
const siteUrl = env.SITE_URL ? env.SITE_URL.replace(/\/*$/, '/') : '';

const siteConfig = {
  ...base,
  apiBaseUrl: (env.SITE_API_BASE_URL || base.apiBaseUrl || '').replace(/\/+$/, ''),
  repoUrl: env.SITE_REPO_URL || base.repoUrl,
  extensionZipUrl: env.SITE_EXTENSION_ZIP_URL || base.extensionZipUrl,
  chromeWebStoreUrl: env.SITE_CHROME_STORE_URL || base.chromeWebStoreUrl,
  demoVideoUrl: env.SITE_DEMO_VIDEO_URL || base.demoVideoUrl,
  demo,
};

/** Shared header and footer, stamped into every page at build time (no layout shift, no JS). */
const NAV = [
  ['index.html#how', 'How it works', 'how'],
  ['playground.html', 'Playground', 'playground'],
  ['demo.html', 'Live demo', 'demo'],
  ['install.html', 'Install', 'install'],
] as const;
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
function header(current: string) {
  const links = NAV.map(([href, label, id]) => `<a href="./${href}"${id === current ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  return `<header class="site-header"><div class="wrap">
  <a class="site-brand" href="./index.html"><span class="site-mark" aria-hidden="true"></span><span class="site-brand-name">Cognitia</span><span class="site-brand-sub">Transaction interceptor</span></a>
  <nav class="nav" id="site-nav" aria-label="Main">${links}<a class="button" href="./install.html">Download</a></nav>
  <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-nav" aria-label="Menu"><span></span><span></span></button>
</div></header>`;
}
function footer() {
  const repoUrl = escapeHtml(siteConfig.repoUrl);
  const repo = repoUrl ? ` · <a href="${repoUrl}">Source</a> · <a href="${repoUrl}/issues">Report an issue</a>` : '';
  return `<footer class="site-footer"><div class="wrap">
  <span>Cognitia by Code-Blooded${repo}</span>
  <span data-api-status>Checking analysis API…</span>
</div></footer>`;
}
/** Search and link-preview metadata for each page, keyed by file name. */
const PAGES: Record<string, { description: string; listed: boolean }> = {
  'index.html': { listed: true, description: 'Cognitia stops every wallet request, simulates it against live chain state and shows a severity-ranked risk report before you sign.' },
  'playground.html': { listed: true, description: 'Run real wallet requests through Cognitia in your browser: drainer approvals, permits, phishing sites and more, simulated against live Ethereum and Sepolia state.' },
  'demo.html': { listed: true, description: 'A deliberately malicious rewards site on Sepolia. Install Cognitia, connect a test wallet and watch it stop each trap before your wallet opens.' },
  'install.html': { listed: true, description: 'Add the Cognitia extension to Chrome, Edge or Brave in about a minute.' },
  '404.html': { listed: false, description: 'This page does not exist.' },
};
const pageUrl = (file: string) => siteUrl + (file === 'index.html' ? '' : file);
function headTags(file: string, html: string) {
  const page = PAGES[file] ?? PAGES['index.html'];
  const title = escapeHtml(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? 'Cognitia');
  const description = escapeHtml(page.description);
  const url = siteUrl && page.listed ? pageUrl(file) : '';
  return [
    `<meta name="description" content="${description}" />`,
    url && `<link rel="canonical" href="${url}" />`,
    '<link rel="apple-touch-icon" href="./apple-touch-icon.png" />',
    '<meta name="theme-color" content="#f6f5f1" />',
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="Cognitia" />',
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    url && `<meta property="og:url" content="${url}" />`,
    // Link previews need an absolute image URL, so it is only set when the site URL is known.
    siteUrl && `<meta property="og:image" content="${siteUrl}og.png" />`,
    siteUrl && '<meta property="og:image:width" content="1200" />',
    siteUrl && '<meta property="og:image:height" content="630" />',
    siteUrl && '<meta property="og:image:alt" content="Cognitia holding a claim() request and rating it Critical before the wallet opens" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    file === '404.html' && '<meta name="robots" content="noindex" />',
  ].filter(Boolean).join('\n    ');
}
const partials = {
  name: 'site-partials',
  transformIndexHtml(html: string, ctx: { filename: string }) {
    const file = basename(ctx.filename);
    // GitHub Pages serves 404.html for a missing path at any depth, so its relative links need a base.
    const base = file === '404.html' && siteUrl ? `<base href="${new URL(siteUrl).pathname}" />\n    ` : '';
    return html
      .replace(/<head>\s*/, (m) => m + base)
      .replace('</head>', `  ${headTags(file, html)}\n  </head>`)
      .replace(/<site-header current="([a-z]*)"><\/site-header>/, (_m, current) => header(current))
      .replace('<site-footer></site-footer>', footer());
  },
  // A sitemap needs absolute URLs, so it is only written when the site URL is known. (No robots.txt:
  // crawlers only read it at a domain's root, and a project site lives under /<repo>/.)
  generateBundle(this: { emitFile: (f: { type: 'asset'; fileName: string; source: string }) => string }) {
    if (!siteUrl) return;
    const urls = Object.keys(PAGES).filter((f) => PAGES[f].listed).map((f) => `  <url><loc>${pageUrl(f)}</loc></url>`);
    this.emitFile({
      type: 'asset',
      fileName: 'sitemap.xml',
      source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
    });
  },
};

export default defineConfig({
  root,
  base: './',
  plugins: [react(), partials],
  define: {
    __SITE_CONFIG__: JSON.stringify(siteConfig),
    // The playground reuses the extension's report component, which reads these at build time.
    'process.env.API_BASE_URL': JSON.stringify(siteConfig.apiBaseUrl),
    'process.env.NODE_ENV': JSON.stringify(env.NODE_ENV ?? 'production'),
  },
  // 127.0.0.1 explicitly: Vite's default binds only ::1 on Windows, so 127.0.0.1 links would not open.
  server: { host: '127.0.0.1', port: Number(env.SITE_PORT ?? 5180), strictPort: true, fs: { allow: [repoRoot] } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(root, 'index.html'),
        install: resolve(root, 'install.html'),
        playground: resolve(root, 'playground.html'),
        demo: resolve(root, 'demo.html'),
        notFound: resolve(root, '404.html'),
      },
    },
  },
});
