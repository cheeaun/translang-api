import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './main.js';
import languages from './languages.json' with { type: 'json' };
import userAgents from './user-agents.json' with { type: 'json' };

const GOOGLE_TRANSLATE_URL = 'https://translate.google.com/translate_a/single';
const WEB_TRANSLATE_URL = 'https://translate-pa.googleapis.com/v1/translateHtml';
const CLIENTS5_TRANSLATE_URL = 'https://clients5.google.com/translate_a/t';

function googleResponse({
  translatedText = 'Bonjour',
  detectedLanguage = 'en',
  pronunciation = null,
} = {}) {
  const segments = [[translatedText, 'Hello', null, null]];
  if (pronunciation) {
    segments.push([null, null, null, pronunciation]);
  }
  return [segments, null, detectedLanguage];
}

function mockFetch(implementation) {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function mockGoogleSuccess(options) {
  return mockFetch(() => Response.json(googleResponse(options)));
}

beforeEach(() => {
  app.resetTranslateState();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('GET /', () => {
  it('lists the API routes', async () => {
    const response = await app.request('/');
    expect(response.status).toBe(200);
    expect(response.headers.get('vary')).toBe('Accept-Encoding');

    const { routes } = await response.json();
    expect(routes).toEqual(
      expect.arrayContaining([
        'GET /api/v1/translate',
        'POST /api/v1/translate',
        'GET /api/v1/languages',
      ]),
    );
  });

  it('returns an empty favicon', async () => {
    const response = await app.request('/favicon.ico');
    expect(response.status).toBe(204);
    expect(response.headers.get('content-type')).toBe(
      'text/plain;charset=UTF-8',
    );
    expect(response.headers.get('vary')).toBeNull();
    expect(await response.text()).toBe('');
  });

  it('does not add Vary to HEAD responses', async () => {
    const response = await app.request('/', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('vary')).toBeNull();
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const response = await app.request('/nope');
    expect(response.status).toBe(404);
    expect(response.headers.get('vary')).toBeNull();
    expect(await response.json()).toEqual({ error: 'Not found' });
  });

  it('handles CORS preflight requests', async () => {
    const response = await app.request('/api/v1/translate', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('vary')).toBe(
      'Access-Control-Request-Headers',
    );
  });
});

describe('GET /api/v1/languages', () => {
  it('returns the supported languages', async () => {
    const response = await app.request('/api/v1/languages');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(await response.json()).toEqual(languages);
  });
});

describe('GET /api/v1/translate', () => {
  it('requires text', async () => {
    const response = await app.request('/api/v1/translate?sl=en&tl=fr');
    expect(response.status).toBe(400);
    expect(response.headers.get('vary')).toBeNull();
    expect(await response.json()).toEqual({
      error: 'Text parameter is required',
    });
  });

  it('rejects an invalid source language', async () => {
    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=xx&tl=fr',
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Invalid source language: xx',
    });
  });

  it('rejects an invalid target language', async () => {
    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=xx',
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Invalid target language: xx',
    });
  });

  it('translates text and caches the response', async () => {
    const fetchMock = mockGoogleSuccess();

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=604800',
    );
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: null,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const requestUrl = new URL(url);
    expect(`${requestUrl.origin}${requestUrl.pathname}`).toBe(
      GOOGLE_TRANSLATE_URL,
    );
    expect(requestUrl.searchParams.get('client')).toBe('dict-chrome-ex');
    expect(requestUrl.searchParams.get('sl')).toBe('en');
    expect(requestUrl.searchParams.get('tl')).toBe('fr');
    expect(requestUrl.searchParams.get('q')).toBe('Hello');
    expect(requestUrl.searchParams.getAll('dt')).toEqual(['t', 'rm', 'ld']);
    expect(init.headers.Accept).toBe('*/*');
    expect(init.headers['Accept-Language']).toBe('en-US,en;q=0.9');
    expect(init.headers.Origin).toBe(
      'chrome-extension://mgijmajocgfcbeboacabfgobmjgjcoja',
    );
    expect(init.headers.Referer).toBeUndefined();
    expect(init.headers['Sec-Fetch-Dest']).toBe('empty');
    expect(init.headers['Sec-Fetch-Mode']).toBe('cors');
    expect(init.headers['Sec-Fetch-Site']).toBe('cross-site');
    expect(userAgents).toContain(init.headers['User-Agent']);
  });

  it('defaults to auto-detect and English', async () => {
    const fetchMock = mockGoogleSuccess();

    await app.request('/api/v1/translate?text=Hello');

    const requestUrl = new URL(fetchMock.mock.calls[0][0]);
    expect(requestUrl.searchParams.get('sl')).toBe('auto');
    expect(requestUrl.searchParams.get('tl')).toBe('en');
  });

  it('returns a pronunciation when available', async () => {
    mockGoogleSuccess({ pronunciation: 'bon-ZHOOR' });

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );

    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: 'bon-ZHOOR',
    });
  });

  it('flags translations that match the input text', async () => {
    mockGoogleSuccess({ translatedText: 'Hello' });

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=en',
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBeNull();
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Hello',
      pronunciation: null,
      error: 'Translation is the same as input text',
    });
  });

  it('returns 500 when the response has no translated text', async () => {
    mockFetch(() => Response.json([[], null, 'en']));

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Translation failed' });
  });

  it('propagates upstream errors', async () => {
    mockFetch(() => new Response('nope', { status: 403 }));

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'Translation API error: 403',
    });
  });

  it('falls back to the web endpoint when legacy is rate limited and remembers it', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.startsWith(WEB_TRANSLATE_URL)) {
        return Response.json([['Bonjour'], ['en']]);
      }
      return new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': '120' },
      });
    });

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=auto&tl=fr',
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=604800',
    );
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: null,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [legacyUrl, legacyInit] = fetchMock.mock.calls[0];
    expect(new URL(legacyUrl).origin + new URL(legacyUrl).pathname).toBe(
      GOOGLE_TRANSLATE_URL,
    );
    expect(new URL(legacyUrl).searchParams.get('client')).toBe(
      'dict-chrome-ex',
    );
    expect(legacyInit.headers['Sec-Fetch-Site']).toBe('cross-site');

    const [webUrl, webInit] = fetchMock.mock.calls[1];
    expect(webUrl).toBe(WEB_TRANSLATE_URL);
    expect(webInit.method).toBe('POST');
    expect(webInit.headers['Content-Type']).toBe('application/json+protobuf');
    expect(webInit.headers['X-Goog-Api-Key']).toBe(
      'AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520',
    );
    expect(webInit.headers.Origin).toBe('https://translate.google.com');
    expect(webInit.headers.Referer).toBe('https://translate.google.com/');
    expect(webInit.headers['Sec-Fetch-Site']).toBe('same-site');
    expect(JSON.parse(webInit.body)).toEqual([
      [['Hello'], 'auto', 'fr'],
      'wt_lib',
    ]);

    const secondResponse = await app.request(
      '/api/v1/translate?text=Goodbye&sl=en&tl=fr',
    );
    expect(secondResponse.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toBe(WEB_TRANSLATE_URL);
  });

  it('falls back to clients5 when legacy and web are rate limited', async () => {
    const fetchMock = mockFetch((url) => {
      if (url.startsWith(CLIENTS5_TRANSLATE_URL)) {
        return Response.json(['Bonjour']);
      }
      return new Response('rate limited', { status: 429 });
    });

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: null,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const hosts = fetchMock.mock.calls.map(([url]) => new URL(url).host);
    expect(hosts).toEqual([
      'translate.google.com',
      'translate-pa.googleapis.com',
      'clients5.google.com',
    ]);
    const clients5Url = new URL(fetchMock.mock.calls[2][0]);
    expect(clients5Url.searchParams.get('client')).toBe('dict-chrome-ex');
    expect(clients5Url.searchParams.get('sl')).toBe('en');
    expect(clients5Url.searchParams.get('tl')).toBe('fr');
    expect(clients5Url.searchParams.get('q')).toBe('Hello');
  });

  it('parses auto-detected language from the clients5 fallback', async () => {
    mockFetch((url) => {
      if (url.startsWith(CLIENTS5_TRANSLATE_URL)) {
        return Response.json([['Bonjour', 'en']]);
      }
      return new Response('rate limited', { status: 429 });
    });

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=auto&tl=fr',
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: null,
    });
  });

  it('escapes and decodes HTML when using the web endpoint', async () => {
    const text = 'a < b && c > d "quoted"\nline two';
    const fetchMock = mockFetch((url) => {
      if (url.startsWith(WEB_TRANSLATE_URL)) {
        return Response.json([
          [
            'a &lt; b &amp;&amp; c &gt; d &quot;cité&quot;<br> ligne deux',
          ],
          ['en'],
        ]);
      }
      return new Response('rate limited', { status: 429 });
    });

    const response = await app.request(
      `/api/v1/translate?text=${encodeURIComponent(text)}&sl=en&tl=fr`,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'a < b && c > d "cité"\nligne deux',
      pronunciation: null,
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual([
      [
        ['a &lt; b &amp;&amp; c &gt; d "quoted"<br>line two'],
        'en',
        'fr',
      ],
      'wt_lib',
    ]);
  });

  it('decodes numeric HTML entities from the web endpoint', async () => {
    mockFetch((url) => {
      if (url.startsWith(WEB_TRANSLATE_URL)) {
        return Response.json([["n&#39;arrêtez pas"], ['en']]);
      }
      return new Response('rate limited', { status: 429 });
    });

    const response = await app.request(
      "/api/v1/translate?text=don't%20stop&sl=en&tl=fr",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: "n'arrêtez pas",
      pronunciation: null,
    });
  });

  it('extracts pronunciation from both legacy segment positions', async () => {
    mockFetch(() =>
      Response.json([
        [
          ['こんにちは', 'Hello', null, null, 10],
          [null, null, "Kon'nichiwa"],
        ],
        null,
        'en',
      ]),
    );

    const response = await app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=ja',
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'こんにちは',
      pronunciation: "Kon'nichiwa",
    });
  });

  it('returns 429 with Retry-After and fails fast when rate limited', async () => {
    const fetchMock = mockFetch(
      () =>
        new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '30' },
        }),
    );

    const requestUrl = '/api/v1/translate?text=Hello&sl=en&tl=fr';
    const response = await app.request(requestUrl);

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: 'Translation API error: 429',
    });
    const retryAfter = Number(response.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(30);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const hosts = fetchMock.mock.calls.map(([url]) => new URL(url).host);
    expect(hosts).toEqual([
      'translate.google.com',
      'translate-pa.googleapis.com',
      'clients5.google.com',
    ]);

    // A second request during the cooldown should not hit Google again.
    const secondResponse = await app.request(requestUrl);
    expect(secondResponse.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('POST /api/v1/translate', () => {
  it('translates a JSON body', async () => {
    mockGoogleSuccess();

    const response = await app.request('/api/v1/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello', sl: 'en', tl: 'fr' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: null,
    });
  });

  it('translates a form body', async () => {
    mockGoogleSuccess();

    const response = await app.request('/api/v1/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        text: 'Hello',
        sl: 'en',
        tl: 'fr',
      }).toString(),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      detected_language: 'en',
      translated_text: 'Bonjour',
      pronunciation: null,
    });
  });

  it('requires text in the body', async () => {
    const response = await app.request('/api/v1/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sl: 'en', tl: 'fr' }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Text parameter is required',
    });
  });

  it('rejects an invalid target language', async () => {
    const response = await app.request('/api/v1/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello', sl: 'en', tl: 'xx' }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Invalid target language: xx',
    });
  });
});
