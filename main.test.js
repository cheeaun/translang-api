import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './main.js';
import languages from './languages.json' with { type: 'json' };
import userAgents from './user-agents.json' with { type: 'json' };

const GOOGLE_TRANSLATE_URL =
  'https://translate.googleapis.com/translate_a/single';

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

  it('retries rate-limited requests with backoff', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = mockFetch(() => {
      calls += 1;
      if (calls < 3) {
        return new Response('rate limited', { status: 429 });
      }
      return Response.json(googleResponse());
    });

    const request = app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );
    await vi.runAllTimersAsync();
    const response = await request;

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const clients = fetchMock.mock.calls.map(([url]) =>
      new URL(url).searchParams.get('client'),
    );
    expect(clients).toEqual(['dict-chrome-ex', 'gtx', 'at']);
    const [, secondInit] = fetchMock.mock.calls[1];
    expect(secondInit.headers.Origin).toBe('https://translate.google.com');
    expect(secondInit.headers.Referer).toBe('https://translate.google.com/');
    expect(secondInit.headers['Sec-Fetch-Site']).toBe('same-site');
    expect(await response.json()).toMatchObject({
      translated_text: 'Bonjour',
    });
  });

  it('gives up after repeated rate limits', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetch(
      () => new Response('rate limited', { status: 429 }),
    );

    const request = app.request(
      '/api/v1/translate?text=Hello&sl=en&tl=fr',
    );
    await vi.runAllTimersAsync();
    const response = await request;

    expect(response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const clients = fetchMock.mock.calls.map(([url]) =>
      new URL(url).searchParams.get('client'),
    );
    expect(clients).toEqual(['dict-chrome-ex', 'gtx', 'at']);
    expect(await response.json()).toEqual({
      error: 'Translation API error: 429',
    });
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
