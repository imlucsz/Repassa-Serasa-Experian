// Run from the frontend root after an API-mode production build.
import { preview } from 'vite';
import { deflateSync, crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';

function chunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(data, crc32(name)));
  return Buffer.concat([length, name, data, crc]);
}

// Original abstract line art. One grayscale byte per pixel, filter 0 per row.
function makeImage(width, height) {
  const pixels = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels[y * (width + 1) + x + 1] = 75 + ((x ^ (y >> 2)) % 128);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const images = [makeImage(3024, 4032), makeImage(768, 1024)];
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const institution = {
  id: id(100),
  name: 'Biblioteca de teste',
  publicAddress: 'Rua fictícia',
  pickupInstructions: 'Na biblioteca',
};
const items = Array.from({ length: 12 }, (_, i) => ({
  id: id(i + 1),
  title: 'Caderno de estudo ' + (i + 1),
  category: 'NOTEBOOK',
  condition: 'GOOD',
  status: 'AVAILABLE',
  createdAt: '2026-11-01T12:00:00Z',
  description: 'Material sintético para ensaio local.',
  institution,
  imageUrl: i === 11 ? null : '/api/v1/uploads/' + id(i + 1) + '.png',
}));
const list = (items) => ({ items, page: 1, pageSize: 20, total: items.length });
const port = Number(process.argv[2] ?? 4382);
const rules = JSON.parse(readFileSync('vercel.json')).headers;
// Only the fixture server consumes the frontend header rule here. Vercel routing
// itself must be verified on preview by the owner.
const staticHeaders =
  rules.find((rule) => rule.headers.some((h) => h.key === 'X-Frame-Options'))
    ?.headers ?? [];
await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port, strictPort: true },
  plugins: [
    {
      name: 'local-fixture',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = new URL(req.url, 'http://127.0.0.1').pathname;
          if (!path.startsWith('/api/')) {
            for (const { key, value } of staticHeaders)
              res.setHeader(key, value);
            return next();
          }
          res.setHeader('Cache-Control', 'no-store');
          const image = items.find((item) => item.imageUrl === path);
          if (image) {
            res.setHeader('Content-Type', 'image/png');
            return res.end(images[items.indexOf(image) < 5 ? 0 : 1]);
          }
          res.setHeader('Content-Type', 'application/json');
          if (path === '/api/v1/materials')
            return res.end(JSON.stringify(list(items)));
          if (path === '/api/v1/institutions')
            return res.end(JSON.stringify(list([institution])));
          const material = items.find(
            (item) => path === '/api/v1/materials/' + item.id,
          );
          if (material) return res.end(JSON.stringify(material));
          res.statusCode = path === '/api/v1/auth/refresh' ? 401 : 404;
          res.end('{}');
        });
      },
    },
  ],
});
console.log(
  'Local PERF-02 fixture ready on 127.0.0.1:' + port + '. PNG bytes:',
  images.map((i) => i.length),
);
