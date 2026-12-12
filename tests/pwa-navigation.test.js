import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

function navigate(path, fetch) {
  const origin = 'https://stillfolio.jyonn.space';
  const cached = new Response('installed release');
  const listeners = {};
  runInNewContext(source.replace('/* BUILD_SHELL */ null', JSON.stringify({
    version: 'installed',
    urls: ['/', '/assets/editor.js'],
  })), {
    self: {
      location: { origin },
      addEventListener(type, listener) { listeners[type] = listener; },
    },
    caches: {
      async open() { return { async match(key) { return key === '/' ? cached : undefined; } }; },
    },
    fetch,
    URL,
    Response,
    AbortSignal,
  });

  let response;
  const request = { url: new URL(path, origin).href, mode: 'navigate', method: 'GET' };
  listeners.fetch({ request, respondWith(result) { response = result; } });
  return response;
}

test('online navigation uses the deployed HTML when an older release is cached', async () => {
  const response = await navigate('/', async (request, options) => {
    assert.equal(request.mode, 'navigate');
    assert.equal(options.cache, 'no-cache');
    return new Response('new release');
  });
  assert.equal(await response.text(), 'new release');
});

test('offline navigation and server errors use the installed HTML', async () => {
  const offline = await navigate('/index.html', async () => { throw new TypeError('offline'); });
  assert.equal(await offline.text(), 'installed release');

  const unavailable = await navigate('/', async () => new Response('unavailable', { status: 503 }));
  assert.equal(await unavailable.text(), 'installed release');
});

test('navigation to authentication and share routes bypasses the offline shell', () => {
  for (const path of ['/auth/sermo/callback', '/oauth/authorize', '/share/example']) {
    assert.equal(navigate(path, () => {}), undefined, path);
  }
});
