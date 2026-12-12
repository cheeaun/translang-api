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

const TRANSLATE_CLIENTS = ['dict-chrome-ex', 'gtx', 'at'];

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

    // Extract pronunciation if available (usually in data[0][1])
    let pronunciation = null;
    if (data[0] && data[0][1]) {
      pronunciation = data[0][1][3];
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

  // Construct the Google Translate API URL
  const apiUrl = new URL('https://translate.googleapis.com/translate_a/single');
  apiUrl.searchParams.append('sl', sourceLanguage);
  apiUrl.searchParams.append('tl', targetLanguage);
  apiUrl.searchParams.append('dt', 't'); // Translation
  apiUrl.searchParams.append('dt', 'rm'); // Romanization
  apiUrl.searchParams.append('dt', 'ld'); // Language detection
  apiUrl.searchParams.append('q', text);

  // Make the request to Google Translate API with UA and client rotation
  let response;
  let retryCount = 0;
  const maxRetries = TRANSLATE_CLIENTS.length;

  while (retryCount < maxRetries) {
    const client = TRANSLATE_CLIENTS[retryCount];
    apiUrl.searchParams.set('client', client);

    response = await fetch(apiUrl.toString(), {
      headers: getBrowserHeaders(client, getRandomUserAgent()),
    });

    if (response.ok || response.status !== 429) {
      break;
    }

    // If response is not ok, wait for a moment before retrying
    console.log(`Retrying (${retryCount + 1}/${maxRetries})...`);
    retryCount++;
    await new Promise((resolve) => setTimeout(resolve, 1000 * retryCount)); // Exponential backoff
  }

  if (!response.ok) {
    console.error(
      `Google Translate API error: ${response.status} ${response.statusText}`,
    );
    return c.json(
      { error: `Translation API error: ${response.status}` },
      response.status,
    );
  }

  const data = await response.json();
  const result = parseTranslateResponse(data);

  if (!result.translated_text) {
    return c.json(
      { error: result?.error || 'Translation failed' },
      500,
    );
  } else if (result.translated_text?.trim() === text.trim()) {
    return c.json(
      {
        ...result,
        error: 'Translation is the same as input text',
      }
    );
  }

  // Cache for a week
  c.header('Cache-Control', 'public, max-age=604800');

  return c.json(result);
}

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
