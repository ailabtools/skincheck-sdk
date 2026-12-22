# SkinCheck for Python

Use this synchronous, typed client on a trusted server running Python 3.10 or later. It uses the standard library. Install from the repository root with `python3 -m pip install ./packages/python`.

## Analyze a portrait and request advice

The example makes two potentially billable submissions. Use a portrait you have permission to process. Store `SKINCHECK_API_KEY` in your server's secret store. Keep credentials, photos, task IDs, results and temporary URLs out of logs and distributed clients.

```python
import os
from pathlib import Path
from skincheck import SkinCheckClient

with SkinCheckClient(os.environ["SKINCHECK_API_KEY"]) as client:
    pro = client.analyze_skin_pro(
        Path("portrait.jpg").read_bytes(),
        return_maps=["red_area", "brown_area"],
        return_marks=["wrinkle_mark"],
    )
    queued = client.create_skincare_advice_task(pro["data"], language="en")
    advice = client.wait_for_task(queued["data"]["task_id"])
    result = advice["data"]["result"]
```

Each method returns the full success envelope with unknown fields preserved. Pass the entire successful Pro `data` object unchanged to advice. Both `complete` and `partial` advice results are successful.

## Methods

| Method | Input and behavior |
| --- | --- |
| `analyze_skin_basic` | JPEG up to 2 MB. Returns the completed analysis. |
| `analyze_skin_advanced` | JPEG up to 5 MB. Set `face_quality_control` and `return_rect_confidence` to 0 or 1. Set `return_maps` to `"red_area"` for a redness map. |
| `analyze_skin_pro` | JPEG up to 8 MB per file. Supply lists for `return_maps` and `return_marks`. For `return_side_results="jawline_info"`, include `left_side_image` or `right_side_image`. Pass colors as a dictionary such as `roi_outline_color={"pores_color": "0000FF"}`. |
| `create_skincare_advice_task` | Queues advice with optional `language`. |
| `create_face_rating_task` | Queues an assessment with optional `output_language`, such as `"en-US"`. |
| `create_attractiveness_test_task` | Queues an image with optional `prompt` and `aspect_ratio`, such as `"16:9"`. |
| `get_task_status` | Reads task metadata by ID. |
| `get_task_result` | Retrieves a completed result by ID. |
| `wait_for_task` | Polls by ID until success or failure and retrieves a successful result once. |

Supply images as `bytes`. Face rating and attractiveness tests accept JPEG, PNG or WebP up to 10 MB. Each dimension must be below 4096 pixels. Skin analysis also requires each dimension above 200 pixels. The SDK checks sizes and image headers without decoding pixels. See the [API documentation](https://www.skincheck.pro/developer-api-docs) for allowed values.

## Transport and errors

The default transport sends the key in the `skincheck-api-key` header over HTTPS to `https://www.skincheck.pro`. It disables redirects and environment proxies. Only set `base_url` to a trusted HTTPS origin. A custom `transport(method, url, headers, body, timeout_ms)` receives credentials and must enforce these safeguards and timeouts. It returns `(http_status, response_bytes)`.

The per-request `timeout_ms` defaults to 90,000. For direct calls, urllib applies it to blocking socket operations. The client checks the elapsed time again when the transport returns, so a slow transfer can take longer than the configured timeout.

Pass a `threading.Event` as `cancel_event` to stop waiting. Polling accepts `interval_ms` from 2,000 to 5,000 (default 2,500). Its total `timeout_ms` defaults to 360,000 and includes result retrieval. An in-flight GET may finish after local cancellation or timeout. The server task remains active. Submissions are never retried. Check for an existing task ID before resubmitting.

Catch `SkinCheckApiError` and inspect `code`, `http_status` and `business_code`. The client checks both `error_code` and `code` on HTTP 200. A failed task reports `data.error.code` when safe to expose.

Run `python3 -m unittest discover -s packages/python/tests -v` from the repository root. Tests use mock responses and synthetic image headers.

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
