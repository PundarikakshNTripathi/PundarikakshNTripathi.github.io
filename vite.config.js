import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { FRAME_ORIGINS } from './src/lib/embeds.js'

// GitHub Pages can't send response headers, so the Content-Security-Policy ships as a <meta> tag.
// Inline scripts (the theme bootstrap in index.html) are allowed by hash, computed at build time.
// Dev mode is left alone because Vite's HMR needs inline scripts.
const csp = (supabaseUrl) => ({
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
        .map(([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`)
      const policy = [
        "default-src 'self'",
        `script-src 'self' ${hashes.join(' ')}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob: https:",
        "font-src 'self' data:",
        // The blog reads and the writer writes through this one Supabase project, if configured.
        `connect-src 'self' https://api.emailjs.com${supabaseUrl ? ` ${supabaseUrl}` : ''}`,
        // Only the embed providers the editor supports (src/lib/embeds.js).
        `frame-src ${FRAME_ORIGINS.join(' ')}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        'upgrade-insecure-requests',
      ].join('; ')
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
    },
  },
})

// RSS feed of published posts, written to dist/feed.xml at build time.
const SITE = 'https://pundarikakshntripathi.github.io'
const xml = (s = '') => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c])
const rss = () => ({
  name: 'rss-feed',
  apply: 'build',
  generateBundle() {
    const posts = JSON.parse(readFileSync('src/data/posts.json', 'utf8'))
      .filter((p) => p.title && p.html && /^[a-z0-9-]+$/.test(p.slug || ''))
      .sort((a, b) => new Date(b.date) - new Date(a.date))
    const items = posts.map((p) => {
      const url = `${SITE}/blog/${p.slug}`
      const html = p.html
        .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
        .replace(/\s(href|src)="(?!https?:|\/|mailto:)[^"]*"/gi, '')
        .replace(/\son\w+="[^"]*"/gi, '')
        .replace(/(src|href)="\//g, `$1="${SITE}/`)
        .replaceAll(']]>', ']]]]><![CDATA[>')
      return `    <item>
      <title>${xml(p.title)}</title>
      <link>${xml(url)}</link>
      <guid isPermaLink="true">${xml(url)}</guid>
      <pubDate>${new Date(p.date).toUTCString()}</pubDate>
      ${p.description || p.subtitle ? `<description>${xml(p.description || p.subtitle)}</description>` : ''}
      ${(p.tags || []).map((t) => `<category>${xml(t)}</category>`).join('')}
      <content:encoded><![CDATA[${html}]]></content:encoded>
    </item>`
    })
    this.emitFile({
      type: 'asset',
      fileName: 'feed.xml',
      source: `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Pundarikaksh N. Tripathi: Writing</title>
    <link>${SITE}/#writing</link>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml" />
    <description>Notes on ML systems, low-bit inference, causal inference and interpretability.</description>
    <language>en</language>
${items.join('\n')}
  </channel>
</rss>
`,
    })
  },
})

// Static per-post HTML shells (`dist/blog/<slug>/index.html`) with post-specific Open Graph & Twitter
// cards so GitHub Pages returns HTTP 200 OK (not the 404.html SPA fallback) for LinkedIn, X, and HN.
const postPages = () => ({
  name: 'post-pages',
  apply: 'build',
  generateBundle(_options, bundle) {
    const entry = bundle['index.html']
    if (!entry || entry.type !== 'asset') return
    const template = String(entry.source)
    const posts = JSON.parse(readFileSync('src/data/posts.json', 'utf8'))
      .filter((p) => p.title && p.html && /^[a-z0-9-]+$/.test(p.slug || ''))
    for (const p of posts) {
      const url = `${SITE}/blog/${p.slug}`
      const title = `${p.title} | Pundarikaksh Narayan Tripathi`
      const desc = p.description || p.subtitle || 'Notes on ML systems, low-bit inference, causal inference and interpretability.'
      const img = p.cover?.src && /^https?:\/\//.test(p.cover.src) ? p.cover.src : `${SITE}/og-card.png`
      const html = template
        .replace(/<title>[^<]*<\/title>/, `<title>${xml(title)}</title>`)
        .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${xml(desc)}" />`)
        .replace(/<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${xml(url)}" />`)
        .replace(/<meta property="og:type" content="[^"]*" \/>/, `<meta property="og:type" content="article" />`)
        .replace(/<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${xml(url)}" />`)
        .replace(/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${xml(p.title)}" />`)
        .replace(/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${xml(desc)}" />`)
        .replace(/<meta property="og:image" content="[^"]*" \/>/, `<meta property="og:image" content="${xml(img)}" />`)
        .replace(/<meta name="twitter:title" content="[^"]*" \/>/, `<meta name="twitter:title" content="${xml(p.title)}" />`)
        .replace(/<meta name="twitter:description" content="[^"]*" \/>/, `<meta name="twitter:description" content="${xml(desc)}" />`)
        .replace(/<meta name="twitter:image" content="[^"]*" \/>/, `<meta name="twitter:image" content="${xml(img)}" />`)
      this.emitFile({ type: 'asset', fileName: `blog/${p.slug}/index.html`, source: html })
    }
  },
})

// A short content hash per résumé PDF. Links carry it as ?v=, so a replaced PDF gets a new URL and
// browsers (and GitHub Pages' 10-minute cache) can't keep showing the old one.
const resumeVersions = () =>
  Object.fromEntries(
    readdirSync('public/resume')
      .filter((f) => f.endsWith('.pdf'))
      .map((f) => [`/resume/${f}`, createHash('sha256').update(readFileSync(`public/resume/${f}`)).digest('hex').slice(0, 8)])
  )

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const url = (env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')
  const supabaseUrl = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) ? url : ''
  // The writer ships only in dev, or when Supabase is fully configured. A half-configured build (URL
  // but no key, or a malformed URL) must not ship it, because local mode has no sign-in.
  const writerOn = mode === 'development' || (!!supabaseUrl && (env.VITE_SUPABASE_ANON_KEY || '').length > 20)
  return {
    base: '/',
    define: { __WRITER__: JSON.stringify(writerOn), __RESUME_VERSIONS__: JSON.stringify(resumeVersions()) },
    plugins: [react(), tailwindcss(), csp(supabaseUrl), rss(), postPages()],
  }
})
