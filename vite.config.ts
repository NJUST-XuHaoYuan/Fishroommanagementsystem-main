import { defineConfig } from 'vite'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'


function figmaAssetResolver() {
  return {
    name: 'figma-asset-resolver',
    resolveId(id) {
      if (id.startsWith('figma:asset/')) {
        const filename = id.replace('figma:asset/', '')
        return path.resolve(__dirname, 'src/assets', filename)
      }
    },
  }
}

function compressedAssets(): Plugin {
  return {
    name: 'compressed-static-assets',
    apply: 'build',
    enforce: 'post',
    // Vite fills in dynamic import preloads at the end of generateBundle.
    // Compress the final files so identity, gzip and Brotli execute identical JS.
    async writeBundle({ dir }, bundle) {
      if (!dir) return
      for (const fileName of Object.keys(bundle)) {
        if (!/^assets\/.+-[\w-]{8,}\.(js|css)$/.test(fileName)) continue
        const file = path.resolve(dir, fileName)
        const body = await readFile(file)
        if (body.length < 2048) continue
        const br = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 8 } })
        await Promise.all([
          writeFile(file + '.br', br),
          writeFile(file + '.gz', gzipSync(body, { level: 9 })),
        ])
      }
    },
  }
}

export default defineConfig({
  plugins: [
    figmaAssetResolver(),
    // The React and Tailwind plugins are both required for Make, even if
    // Tailwind is not being actively used – do not remove them
    react(),
    tailwindcss(),
    compressedAssets(),
  ],
  resolve: {
    alias: {
      // Alias @ to the src directory
      '@': path.resolve(__dirname, './src'),
    },
  },

  // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
  assetsInclude: ['**/*.svg', '**/*.csv'],
  build: {
    rollupOptions: {
      output: {
        // Reuse React across releases that only change business logic.
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-runtime'
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
})
