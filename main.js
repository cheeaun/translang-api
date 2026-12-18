import { Hono } from 'hono';
import { cors } from 'hono/cors';
import userAgents from './user-agents.json' with { type: 'json' };
import languages from './languages.json' with { type: 'json' };

const DEFAULT_SL = 'auto';
const DEFAULT_TL = 'en';

const app = new Hono();

function getRandomUserAgent() {
  return userAgents[Math.floor(Math.random() * userAgents.length)];
}

const LEGACY_TRANSLATE_URL = 'https://translate.google.com/translate_a/single';
const WEB_TRANSLATE_URL = 'https://translate-pa.googleapis.com/v1/translateHtml';
const CLIENTS5_TRANSLATE_URL = 'https://clients5.google.com/translate_a/t';
// Public key embedded in Google Translate's own web frontend.
const WEB_TRANSLATE_API_KEY = 'AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520';
const WEB_TRANSLATE_CLIENT_ID = 'wt_lib';

const RATE_LIMIT_COOLDOWN_MS = 60_000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;

const HTML_ENTITIES = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
};

function getBrowserHeaders(client, userAgent) {
  const isExtension = client === 'dict-chrome-ex';
  const headers = {
    'User-Agent': userAgent,
    'Accept': '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Origin': isExtension
      ? 'chrome-extension://mgijmajocgfcbeboacabfgobmjgjcoja'
      : 'https://translate.google.com',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': isExtension ? 'cross-site' : 'same-site',
  };
  if (!isExtension) {
    headers.Referer = 'https://translate.google.com/';
  }
  return headers;
}

// Parse the Google Translate API response
function parseTranslateResponse(data) {
  try {
    // console.log({ data });
    // The response structure is complex and nested
    // First array contains translation segments
    const translationSegments = data[0] || [];

    // Extract translated text by joining all segments
    let translatedText = '';
    for (const segment of translationSegments) {
      if (segment[0]) {
        translatedText += segment[0];
      }
    }

    // Extract detected language from the second-to-last array
    const detectedLanguage = data[2] || null;

    // Extract pronunciation/romanization if available. Google puts it in a
    // follow-up segment at index 2 or 3 depending on the language pair.
    let pronunciation = null;
    for (const segment of translationSegments) {
      if (!Array.isArray(segment) || segment[0] != null) continue;
      if (typeof segment[2] === 'string') {
        pronunciation = segment[2];
        break;
      }
      if (typeof segment[3] === 'string') {
        pronunciation = segment[3];
        break;
      }
    }

    return {
      detected_language: detectedLanguage,
      translated_text: translatedText,
      pronunciation,
    };
  } catch (error) {
    console.error('Error parsing translation response:', error);
    return {
      error: 'Failed to parse translation response',
    };
  }
}

function parseTranslateHtmlResponse(data, sourceLanguage) {
  try {
    const translationChunks = Array.isArray(data?.[0]) ? data[0] : [];
    const translatedText = translationChunks
      .filter((chunk) => typeof chunk === 'string')
      .join('');
    const detectedLanguage =
      (Array.isArray(data?.[1]) && data[1][0]) ||
      (sourceLanguage !== 'auto' ? sourceLanguage : null);

    return {
      detected_language: detectedLanguage,
      translated_text: decodeTranslateHtml(translatedText),
      pronunciation: null,
    };
  } catch (error) {
    console.error('Error parsing web translation response:', error);
    return {
      error: 'Failed to parse translation response',
    };
  }
}

function parseClients5Response(data, sourceLanguage) {
  try {
    let translatedText = '';
    let detectedLanguage = null;

    if (Array.isArray(data)) {
      if (typeof data[0] === 'string') {
        translatedText = data.join('');
      } else if (Array.isArray(data[0])) {
        translatedText = data
          .map((item) => (Array.isArray(item) ? item[0] || '' : ''))
          .join('');
        detectedLanguage = data[0][1] || null;
      }
    }

    if (!detectedLanguage && sourceLanguage !== 'auto') {
      detectedLanguage = sourceLanguage;
    }

    return {
      detected_language: detectedLanguage,
      translated_text: translatedText,
      pronunciation: null,
    };
  } catch (error) {
    console.error('Error parsing clients5 translation response:', error);
    return {
      error: 'Failed to parse translation response',
    };
  }
}

function encodeForTranslateHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n|\r|\n/g, '<br>');
}

function decodeTranslateHtml(html) {
  return html
    // Google inserts a space after <br> tags it emits; drop that formatting
    // space so newlines round-trip without gaining a leading space.
    .replace(/<br\s*\/?>[ \t]?/gi, '\n')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
      const lowerEntity = entity.toLowerCase();
      if (lowerEntity.startsWith('#x')) {
        const codePoint = parseInt(lowerEntity.slice(2), 16);
        return Number.isFinite(codePoint) && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }
      if (lowerEntity.startsWith('#')) {
        const codePoint = parseInt(lowerEntity.slice(1), 10);
        return Number.isFinite(codePoint) && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }
      return HTML_ENTITIES[lowerEntity] ?? match;
    });
}

const TRANSLATE_PROVIDERS = [
  {
    name: 'legacy',
    buildRequest({ text, sourceLanguage, targetLanguage }) {
      const apiUrl = new URL(LEGACY_TRANSLATE_URL);
      apiUrl.searchParams.append('sl', sourceLanguage);
      apiUrl.searchParams.append('tl', targetLanguage);
      apiUrl.searchParams.append('dt', 't');
      apiUrl.searchParams.append('dt', 'rm');
      apiUrl.searchParams.append('dt', 'ld');
      apiUrl.searchParams.append('q', text);
      apiUrl.searchParams.append('client', 'dict-chrome-ex');
      return {
        url: apiUrl.toString(),
        init: {
          headers: getBrowserHeaders('dict-chrome-ex', getRandomUserAgent()),
        },
      };
    },
    async parseResponse(response) {
      const data = await response.json();
      return parseTranslateResponse(data);
    },
  },
  {
    name: 'web',
    buildRequest({ text, sourceLanguage, targetLanguage }) {
      const payload = [
        [[encodeForTranslateHtml(text)], sourceLanguage, targetLanguage],
        WEB_TRANSLATE_CLIENT_ID,
      ];
      return {
        url: WEB_TRANSLATE_URL,
        init: {
          method: 'POST',
          headers: {
            ...getBrowserHeaders('gtx', getRandomUserAgent()),
            'Content-Type': 'application/json+protobuf',
            'X-Goog-Api-Key': WEB_TRANSLATE_API_KEY,
          },
          body: JSON.stringify(payload),
        },
      };
    },
    async parseResponse(response, { sourceLanguage }) {
      const data = await response.json();
      return parseTranslateHtmlResponse(data, sourceLanguage);
    },
  },
  {
    name: 'clients5',
    buildRequest({ text, sourceLanguage, targetLanguage }) {
      const apiUrl = new URL(CLIENTS5_TRANSLATE_URL);
      apiUrl.searchParams.append('client', 'dict-chrome-ex');
      apiUrl.searchParams.append('sl', sourceLanguage);
      apiUrl.searchParams.append('tl', targetLanguage);
      apiUrl.searchParams.append('q', text);
      return {
        url: apiUrl.toString(),
        init: {
          headers: getBrowserHeaders('dict-chrome-ex', getRandomUserAgent()),
        },
      };
    },
    async parseResponse(response, { sourceLanguage }) {
      const data = await response.json();
      return parseClients5Response(data, sourceLanguage);
    },
  },
];

function createTranslateState() {
  return {
    preferredProviderIndex: 0,
    providerCooldowns: new Map(),
  };
}

let translateState = createTranslateState();

// Exposed for tests to isolate provider cooldown/preference state.
app.resetTranslateState = () => {
  translateState = createTranslateState();
};

function getRetryAfterMs(response) {
  const retryAfter = response.headers.get('Retry-After');
  if (!retryAfter) {
    return RATE_LIMIT_COOLDOWN_MS;
  }

  const seconds = Number(retryAfter);
  let cooldownMs = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(retryAfter) - Date.now();

  if (!Number.isFinite(cooldownMs) || cooldownMs <= 0) {
    cooldownMs = RATE_LIMIT_COOLDOWN_MS;
  }

  return Math.min(cooldownMs, MAX_RATE_LIMIT_COOLDOWN_MS);
}

function getProviderOrder(now) {
  const providerOrder = [];
  const providerCount = TRANSLATE_PROVIDERS.length;

  for (let offset = 0; offset < providerCount; offset++) {
    const index =
      (translateState.preferredProviderIndex + offset) % providerCount;
    const provider = TRANSLATE_PROVIDERS[index];
    const cooldownUntil =
      translateState.providerCooldowns.get(provider.name) || 0;
    if (cooldownUntil <= now) {
      providerOrder.push(index);
    }
  }

  return providerOrder;
}

function getNextRetryAfterSeconds() {
  const now = Date.now();
  const activeCooldowns = Array.from(
    translateState.providerCooldowns.values(),
  ).filter((cooldownUntil) => cooldownUntil > now);

  if (activeCooldowns.length === 0) {
    return 1;
  }

  return Math.max(1, Math.ceil((Math.min(...activeCooldowns) - now) / 1000));
}

app.use(
  '*',
  cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'OPTIONS'],
  }),
);

app.use('*', async (c, next) => {
  await next();
  if (c.req.method !== 'HEAD' && c.res.status === 200) {
    c.header('Vary', 'Accept-Encoding');
  }
});

app.get('/', (c) => {
  const routes = app.routes.reduce((acc, route) => {
    if (route.path.startsWith('/api')) {
      acc.push(`${route.method} ${route.path}`);
    }
    return acc;
  }, []);
  return c.json({ routes });
});

app.get('/favicon.ico', (c) => {
  return c.body(null, 204, {
    'Content-Type': 'text/plain;charset=UTF-8',
  });
});

app.get('/api/v1/translate', async (c) => {
  const url = new URL(c.req.url);
  const sourceLanguage = url.searchParams.get('sl') || DEFAULT_SL;
  const targetLanguage = url.searchParams.get('tl') || DEFAULT_TL;
  const text = url.searchParams.get('text') || '';

  if (!text) {
    return c.json({ error: 'Text parameter is required' }, 400);
  }

  return await translateText(c, sourceLanguage, targetLanguage, text);
});

app.get('/api/v1/languages', (c) => {
  c.header('Cache-Control', 'public, max-age=86400');
  return c.json(languages);
});

app.post('/api/v1/translate', async (c) => {
  let sourceLanguage = DEFAULT_SL;
  let targetLanguage = DEFAULT_TL;
  let text = '';

  try {
    // Try to parse as JSON first
    const body = await c.req.json();
    sourceLanguage = body.sl || sourceLanguage;
    targetLanguage = body.tl || targetLanguage;
    text = body.text || '';
  } catch (error) {
    console.error('Error parsing JSON:', error);
    // If JSON parsing fails, try to get form data
    const formData = await c.req.formData();
    sourceLanguage = formData.get('sl') || sourceLanguage;
    targetLanguage = formData.get('tl') || targetLanguage;
    text = formData.get('text') || '';
  }

  if (!text) {
    return c.json({ error: 'Text parameter is required' }, 400);
  }

  return await translateText(c, sourceLanguage, targetLanguage, text);
});

async function translateText(c, sourceLanguage, targetLanguage, text) {
  // Validate source language
  if (sourceLanguage !== 'auto' && !languages.sl[sourceLanguage]) {
    return c.json({ error: `Invalid source language: ${sourceLanguage}` }, 400);
  }

  // Validate target language
  if (!languages.tl[targetLanguage]) {
    return c.json({ error: `Invalid target language: ${targetLanguage}` }, 400);
  }

  const context = { text, sourceLanguage, targetLanguage };
  const providerOrder = getProviderOrder(Date.now());

  // Every provider is currently cooling down after a 429. Fail fast instead of
  // sending another request to Google and extending the rate limit.
  if (providerOrder.length === 0) {
    c.header('Retry-After', String(getNextRetryAfterSeconds()));
    return c.json({ error: 'Translation API error: 429' }, 429);
  }

  let hadRateLimit = false;
  let lastErrorStatus = null;
  let lastResult = null;

  for (const index of providerOrder) {
    const provider = TRANSLATE_PROVIDERS[index];
    const { url, init } = provider.buildRequest(context);

    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      console.error(
        `Google Translate request failed (${provider.name}):`,
        error,
      );
      continue;
    }

    if (response.ok) {
      let result;
      try {
        result = await provider.parseResponse(response, context);
      } catch (error) {
        console.error(
          `Error parsing translation response (${provider.name}):`,
          error,
        );
        continue;
      }

      if (!result.translated_text) {
        lastResult = result;
        continue;
      }

      // Remember the endpoint that actually works so subsequent requests skip
      // the rate-limited one instead of retrying it on every request.
      translateState.preferredProviderIndex = index;
      translateState.providerCooldowns.delete(provider.name);

      if (result.translated_text.trim() === text.trim()) {
        return c.json({
          ...result,
          error: 'Translation is the same as input text',
        });
      }

      // Cache for a week
      c.header('Cache-Control', 'public, max-age=604800');

      return c.json(result);
    }

    if (response.status === 429) {
      hadRateLimit = true;
      const cooldownMs = getRetryAfterMs(response);
      translateState.providerCooldowns.set(
        provider.name,
        Date.now() + cooldownMs,
      );
      continue;
    }

    lastErrorStatus = response.status;
  }

  if (hadRateLimit) {
    c.header('Retry-After', String(getNextRetryAfterSeconds()));
    return c.json({ error: 'Translation API error: 429' }, 429);
  }

  if (lastResult) {
    return c.json({ error: lastResult.error || 'Translation failed' }, 500);
  }

  if (lastErrorStatus) {
    console.error(`Google Translate API error: ${lastErrorStatus}`);
    return c.json(
      { error: `Translation API error: ${lastErrorStatus}` },
      lastErrorStatus,
    );
  }

  console.error('Google Translate API error: all providers failed');
  return c.json({ error: 'Translation failed' }, 500);
}

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
