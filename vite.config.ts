import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The PDF library reads some papers only with files it keeps beside itself: decoders for JPEG 2000
 * and JBIG2 pictures, colour profiles, character maps and the standard fonts. They are put under
 * pdfjs/ in the built site, and served from the library's own folder while developing.
 */
const PDF_FILES = ['wasm', 'iccs', 'cmaps', 'standard_fonts'];
function pdfFiles(): Plugin {
  const from = join(process.cwd(), 'node_modules/pdfjs-dist');
  let out = 'dist';
  return {
    name: 'pdf-files',
    configResolved(config) {
      out = join(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const at = (req.url ?? '').split('?')[0];
        if (!at.startsWith('/pdfjs/')) return next();
        const file = normalize(join(from, decodeURIComponent(at.slice('/pdfjs/'.length))));
        if (!file.startsWith(from) || !existsSync(file) || !statSync(file).isFile()) return next();
        if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      for (const dir of PDF_FILES) cpSync(join(from, dir), join(out, 'pdfjs', dir), { recursive: true });
    },
  };
}

// base './' lets the built site run from any path (GitHub Pages, Cloudflare Pages).
export default defineConfig({ base: './', plugins: [react(), pdfFiles()] });
