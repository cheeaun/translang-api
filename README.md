# TransLang API

A simple translation API that acts as a proxy for Google Translate, built with [Cloudflare Workers](https://workers.cloudflare.com/) and [Hono](https://hono.dev/).

## Features

- REST API with both GET and POST endpoints
- CORS enabled

## Installation

1. Make sure you have [Node.js](https://nodejs.org/) installed.
2. Clone this repository.
3. Install dependencies with `npm install`.

## Usage

### Start the server

```bash
# Development mode
npm run dev

# Build the Worker
npm run build

# Deploy to Cloudflare
npm run deploy
```

The server will run on `http://localhost:8787` by default. The Worker is
configured in `cloudflare.config.ts`. Deploying requires a Cloudflare account
(`npx cf auth login`).

## API Endpoints

### List Available Endpoints

```
GET /
```

Returns a list of available API endpoints.

### Translate Text

#### GET Method

```
GET /api/v1/translate?text=Hello&sl=en&tl=fr
```

Parameters:
- `text`: The text to translate (required)
- `sl`: Source language code (optional, defaults to 'auto' for auto-detection)
- `tl`: Target language code (optional, defaults to 'en')

#### POST Method

```
POST /api/v1/translate
```

Accepts both JSON and form data:

JSON format:
```json
{
  "text": "Hello",
  "sl": "en",
  "tl": "fr"
}
```

Form data:
- `text`: The text to translate
- `sl`: Source language code
- `tl`: Target language code

#### Response Format

```json
{
  "detected_language": "en",
  "translated_text": "Bonjour",
  "pronunciation": null
}
```

### List Supported Languages

```
GET /api/v1/languages
```

Returns a JSON object with all supported source (`sl`) and target (`tl`) languages.

## Cache

Translations may be cached for one week via `Cache-Control` header to improve performance and reduce API calls.

## Development

### Available Tasks

- `npm run dev`: Run the Worker locally with `cf dev`
- `npm run build`: Build the Worker with `cf build`
- `npm run deploy`: Deploy the Worker with `cf deploy`
- `npm run deploy:dry-run`: Validate a deployment without uploading
- `npm test`: Run the Vitest test suite
- `npm run fetch-languages`: Update the languages.json file from Google Translate
- `npm run count-languages`: Count the number of supported languages

### Tests

Tests use Vitest and Hono's built-in `app.request()` helper. Outbound Google
Translate requests are mocked, so the suite needs no network access.

```bash
npm test
```

## Privacy

Please refer to the [Privacy Policy](PRIVACY.md) for details on how data is handled.

## License

[MIT](https://cheeaun.mit-license.org/)
