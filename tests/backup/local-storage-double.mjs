#!/usr/bin/env node
/**
 * Loopback-only Supabase Storage-shaped double for owner-controlled local restore rehearsals.
 *
 * This is not a production emulator and must never be exposed beyond 127.0.0.1.
 * It implements only the private bucket/list/upload/download shapes needed by the
 * RC-07 backup tools. Objects are held in memory and disappear when the process stops.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from '../../backend/scripts/backup/lib/backup-utils.mjs';

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`Usage: LOCAL_STORAGE_SERVICE_KEY=<random-local-key> node tests/backup/local-storage-double.mjs [--port 55440]
Starts a loopback-only in-memory Storage double for local restore rehearsal. The key is local-only;
use a random value, never a production service-role key.`);
  process.exit(0);
}

const port = Number(args.port || 55440);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be an integer 1-65535');
const serviceKey = process.env.LOCAL_STORAGE_SERVICE_KEY;
if (!serviceKey || serviceKey.length < 32) {
  throw new Error('LOCAL_STORAGE_SERVICE_KEY must be a random local-only value of at least 32 characters; never use a production service-role key');
}
if (/^eyJ[A-Za-z0-9_-]+\./u.test(serviceKey)) {
  throw new Error('LOCAL_STORAGE_SERVICE_KEY looks like a real Supabase JWT; use a random local-only rehearsal value instead');
}

const bucket = 'repassa-uploads';
const objects = new Map();

function storageObject(buffer, contentType) {
  const now = new Date().toISOString();
  return {
    buffer,
    size: buffer.length,
    contentType,
    eTag: createHash('md5').update(buffer).digest('hex'),
    createdAt: now,
    updatedAt: now,
  };
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.headers.authorization !== `Bearer ${serviceKey}` && request.headers.apikey !== serviceKey) {
      json(response, 403, { error: 'unauthorized' });
      return;
    }

    if (request.method === 'GET' && url.pathname === `/storage/v1/bucket/${bucket}`) {
      json(response, 200, {
        id: bucket,
        name: bucket,
        public: false,
        file_size_limit: 5242880,
        allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === `/storage/v1/object/list/${bucket}`) {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}');
      const prefix = body.prefix || '';
      const limit = Number(body.limit || 100);
      const offset = Number(body.offset || 0);
      const childrenByName = new Map();
      for (const [key, object] of objects) {
        if (prefix && !key.startsWith(`${prefix}/`)) continue;
        const remainder = prefix ? key.slice(prefix.length + 1) : key;
        if (!remainder) continue;
        const slash = remainder.indexOf('/');
        if (slash >= 0) {
          const name = remainder.slice(0, slash);
          if (!childrenByName.has(name)) {
            childrenByName.set(name, { name, id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null });
          }
        } else if (!childrenByName.has(remainder)) {
          childrenByName.set(remainder, {
            name: remainder,
            id: randomUUID(),
            updated_at: object.updatedAt,
            created_at: object.createdAt,
            last_accessed_at: object.updatedAt,
            metadata: { eTag: object.eTag, size: object.size, mimetype: object.contentType },
          });
        }
      }
      const entries = [...childrenByName.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit);
      json(response, 200, entries);
      return;
    }

    const objectPrefix = `/storage/v1/object/${bucket}/`;
    if (url.pathname.startsWith(objectPrefix)) {
      const key = url.pathname.slice(objectPrefix.length).split('/').map(decodeURIComponent).join('/');
      if (request.method === 'GET') {
        const object = objects.get(key);
        if (!object) {
          json(response, 404, { error: 'not found' });
          return;
        }
        response.writeHead(200, { 'content-type': object.contentType, 'content-length': object.buffer.length, 'cache-control': 'no-store' });
        response.end(object.buffer);
        return;
      }
      if (request.method === 'POST') {
        if (objects.has(key) && request.headers['x-upsert'] === 'false') {
          json(response, 400, { error: 'duplicate' });
          return;
        }
        const body = await readBody(request);
        objects.set(key, storageObject(body, request.headers['content-type'] || 'application/octet-stream'));
        json(response, 200, { Key: key });
        return;
      }
    }

    json(response, 404, { error: `unhandled ${request.method} ${url.pathname}` });
  } catch (error) {
    json(response, 500, { error: error.message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`READY http://127.0.0.1:${port}`);
  console.log('Loopback-only in-memory Storage double. Stop the process when rehearsal finishes.');
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
