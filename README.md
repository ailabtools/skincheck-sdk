# SkinCheck SDK
[![CI](https://github.com/ailabtools/skincheck-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/ailabtools/skincheck-sdk/actions/workflows/ci.yml)

Server-side clients for the [SkinCheck Developer API](https://www.skincheck.pro/developer-api-docs). Both clients use only their language runtime. They accept image bytes, preserve the full response envelope and expose a helper for polling asynchronous tasks.

For a ready-made report with interactive maps, care guidance and PDF export, try [SkinCheck Report UI](https://github.com/ailabtools/skincheck-report-ui). Its local demo runs without credentials or API charges.

## Quick start from a checkout

Use Node.js 20.9+ or Python 3.10+. Install the corresponding local package into your application. The examples assume a server process with `SKINCHECK_API_KEY` configured and a JPEG portrait you have permission to process. Running either example submits a paid analysis.

### Node.js and TypeScript

Install with `npm install ./packages/node`. Use an ES module on the server.

```js
import { readFile } from 'node:fs/promises';

import { SkinCheckClient } from '@ailabtools/skincheck';
const client = new SkinCheckClient({ apiKey: process.env.SKINCHECK_API_KEY });
const pro = await client.analyzeSkinPro(await readFile('portrait.jpg'));
```

### Python

Install with `python3 -m pip install ./packages/python` in a virtual environment. The package name is `skincheck-sdk` and its import name is `skincheck`.

```py
import os
from pathlib import Path

from skincheck import SkinCheckClient
with SkinCheckClient(os.environ["SKINCHECK_API_KEY"]) as client:
    pro = client.analyze_skin_pro(Path("portrait.jpg").read_bytes())
```

See the [Node guide](packages/node/README.md) and [Python guide](packages/python/README.md) for optional parameters, polling and error handling.

## API coverage

| Operation | Node.js | Python | Input |
| --- | --- | --- | --- |
| Basic analysis | `analyzeSkinBasic` | `analyze_skin_basic` | JPEG up to 2 MiB |
| Advanced analysis | `analyzeSkinAdvanced` | `analyze_skin_advanced` | JPEG up to 5 MiB |
| Pro analysis | `analyzeSkinPro` | `analyze_skin_pro` | Front and optional profiles, up to 8 MiB per JPEG |
| Skincare advice | `createSkincareAdviceTask` | `create_skincare_advice_task` | Complete successful Pro `data` object |
| Face rating | `createFaceRatingTask` | `create_face_rating_task` | JPEG, PNG or WebP up to 10 MiB |
| Attractiveness test | `createAttractivenessTestTask` | `create_attractiveness_test_task` | JPEG, PNG or WebP up to 10 MiB |
| Task status | `getTaskStatus` | `get_task_status` | Task ID |
| Task result | `getTaskResult` | `get_task_result` | Successful task ID |

Skin analysis images must measure 201–4095 pixels on each axis. Both portrait tasks accept images below 4096 pixels on each axis.

The three analysis methods return the result directly in `data.result`. The three creation methods return a queued task. Save `data.task_id` and pass it to `waitForTask` or `wait_for_task` to poll at intervals of 2–5 seconds and retrieve the result. Both complete and partial care reports are successful responses. Additional result fields pass through unchanged. See the [OpenAPI 3.1 contract](https://www.skincheck.pro/openapi.json) for the full request and response schemas.

## Safe integration

- Keep your key on the server. Never distribute it in web or mobile code. Use the [Flutter proxy example](examples/flutter-dart/README.md) for mobile apps. The [PHP](examples/php/analyze_skin_pro.php) and [Go](examples/go/main.go) examples run on a server.
- Use the default HTTPS endpoint or an HTTPS origin you control. Both clients reject redirects. Protect your own endpoints with authentication, rate limits and spending limits. Keep keys, images, signed URLs and reports out of logs.
- Catch `SkinCheckApiError` for transport, business and task failures. An HTTP 200 response can contain a business error. Submissions are never retried automatically. After a timeout, check for an existing task before submitting again. Canceling a local wait does not cancel a server task.
- Results are intended for cosmetic guidance. They do not diagnose medical conditions or replace professional medical advice.

## Offline checks

From the repository root, run the following with Node.js and Python installed. All requests are simulated.

```sh
node --test packages/node/tests/*.test.mjs tests/*.test.mjs
python3 -m unittest discover -s packages/python/tests -v
```

The repository tests use the published v1 contract values. Set `SKINCHECK_OPENAPI_PATH` to a local copy of the official JSON file to check those values against a new revision without making network requests.

## License

[MIT](LICENSE)
