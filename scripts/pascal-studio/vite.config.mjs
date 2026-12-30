import {fileURLToPath} from 'node:url'
const localImage = fileURLToPath(new URL('image.jsx',import.meta.url))
import tailwindcss from '@tailwindcss/vite'
export default {
  resolve:{alias:Object.fromEntries(['next/image','next/dist/shared/lib/match-remote-pattern',
    'next/dist/shared/lib/image-config','next/dist/shared/lib/image-config-context.shared-runtime'].map(k=>[k,localImage]))},
  base:'./', plugins:[tailwindcss()],
  define:{'process.env.NODE_ENV':'"production"'},
  build:{target:'esnext',minify:false,reportCompressedSize:false},
  worker:{format:'es'},
}
