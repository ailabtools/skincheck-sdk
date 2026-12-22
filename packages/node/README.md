# SkinCheck for Node.js

Use this ESM client on a trusted server running Node.js 20.9 or later. It uses native fetch and FormData and includes TypeScript declarations. From the SDK checkout, install the local package with `npm install ./packages/node`.

Keep `SKINCHECK_API_KEY` in your server's secret store. Never ship it to browsers or mobile apps. The client sends it in the `skincheck-api-key` header. The default origin is `https://www.skincheck.pro`. Set `baseUrl` only to a trusted HTTPS origin under your control. Redirects are disabled.

## Pro analysis and optional advice

The following example makes two potentially billable submissions. Use a portrait you have permission to process. Keep photos, task IDs, results and temporary image URLs out of logs.

```js
import { readFile } from 'node:fs/promises';
import { SkinCheckClient } from '@ailabtools/skincheck';

const client = new SkinCheckClient({ apiKey: process.env.SKINCHECK_API_KEY });
const image = await readFile('portrait.jpg');
const pro = await client.analyzeSkinPro(image, {
  returnMaps: ['red_area', 'brown_area'],
  returnMarks: ['wrinkle_mark'],
});
const queued = await client.createSkincareAdviceTask(pro.data, { language: 'en' });
const advice = await client.waitForTask(queued.data.task_id);
const result = advice.data.result;
```

Each call returns the full success envelope, including unknown fields. Pass the entire successful Pro `data` object unchanged to advice. Both `complete` and `partial` advice results are successful.

## Methods

| Method | Input and behavior |
| --- | --- |
| `analyzeSkinBasic` | JPEG up to 2 MB. Returns the result directly. |
| `analyzeSkinAdvanced` | JPEG up to 5 MB. Accepts `faceQualityControl` and `returnRectConfidence` as 0 or 1 and `returnMaps` as `'red_area'`. |
| `analyzeSkinPro` | JPEG up to 8 MB per file. Accepts lists of map and mark names. `returnSideResults` set to `'jawline_info'` requires `leftSideImage` or `rightSideImage`. Supply `roiOutlineColor` as an object with fields such as `pores_color` and six hex digits per color. |
| `createSkincareAdviceTask` | Queues guidance with optional `language`. |
| `createFaceRatingTask` | Queues a portrait assessment with optional `outputLanguage`, such as `'en-US'`. |
| `createAttractivenessTestTask` | Queues a portrait result with optional `prompt` and `aspectRatio`, such as `'16:9'`. |
| `getTaskStatus` | Reads task metadata by ID. |
| `getTaskResult` | Reads a succeeded task by ID. |
| `waitForTask` | Polls by ID, then fetches the result once. |

Supply a Buffer or Uint8Array. Both portrait tasks accept JPEG, PNG and WebP up to 10 MB. Every dimension must be below 4096 px. Skin analysis also requires every dimension above 200 px. The SDK checks file headers and sizes without decoding the full image. See the [API documentation](https://www.skincheck.pro/developer-api-docs) and [declarations](src/index.d.ts) for allowed values.

## Timeouts and errors

Pass an optional `signal` in the second argument of any method to cancel local work. Constructor `timeoutMs` defaults to 90,000 per request. Polling accepts `intervalMs` from 2,000 to 5,000 (default 2,500) and a total `timeoutMs` of 360,000 by default, including the result request. Cancellation cannot undo a submission. The SDK never retries submissions. Check for an existing task ID before resubmitting after a timeout.

Catch `SkinCheckApiError` and inspect `code`, `httpStatus` and `businessCode` when present. The client checks both `error_code` and `code` even on HTTP 200. Failed tasks raise the nested `data.error.code` when safe to expose.

Run `node --test tests/client.test.mjs` in this directory. Tests mock fetch and require no credentials or network access.

## License

MIT License

Copyright (c) 2026 SkinCheck

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
