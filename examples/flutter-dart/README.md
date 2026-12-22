# Flutter and Dart mobile example

Copy `skincheck_proxy_client.dart` into your app and replace `_proxyHost` with your HTTPS gateway host. The client uses `dart:io` and needs no packages. Use a short-lived session token issued by your app. Keep the SkinCheck API key on your server.

```dart
import 'skincheck_proxy_client.dart';

// Inside an async function with a Uint8List and a signed-in user's token.
final report = await analyzePortrait(jpeg: portraitBytes, sessionToken: token);
final result = report['analysis']['data']['result'];
```

## Gateway contract

- Accept `POST /api/analyze` with the raw JPEG body, `Content-Type: image/jpeg` and `Authorization: Bearer <app-session-token>`. Validate the session, enforce per-user quotas and check the image on the server. Accept a front portrait up to 8 MiB with each dimension between 201 and 4095 pixels.
- Send the validated portrait to Pro as multipart field `image`. Verify the HTTP status, `error_code`, `code` and task status. Return a sanitized non-200 error on failure.
- Pass `advice: true` to append `?advice=1`. This requests a second paid task. The server sends the complete Pro `data` object for advice and polls for the result.
- Return HTTP 200 with JSON fields `analysis` (the full successful Pro envelope) and `advice` (the advice task's `data.result` or `null`). If advice fails, preserve the analysis and include an optional `warning` string.

The report UI demo checks same-origin browser headers and rejects native requests. Add an authenticated mobile route that reuses the server logic. Keep the browser checks intact and never spoof the browser origin.

Obtain consent before upload. Keep photos, reports and credentials out of logs and caches. The client follows no redirects and makes one attempt. Check task status after a timeout before submitting again to avoid duplicate charges.
