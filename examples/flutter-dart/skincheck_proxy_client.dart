import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

// Replace this host with your own authenticated mobile gateway.
const _proxyHost = 'api.example.invalid';

Future<Map<String, dynamic>> analyzePortrait({
  required Uint8List jpeg,
  required String sessionToken,
  bool advice = false,
}) async {
  if (_proxyHost.endsWith('.invalid')) {
    throw StateError('Configure your mobile gateway host first.');
  }
  if (jpeg.length < 3 || jpeg.length > 8 * 1024 * 1024 ||
      jpeg[0] != 0xff || jpeg[1] != 0xd8 || jpeg[2] != 0xff) {
    throw ArgumentError('Supply a JPEG up to 8 MiB.');
  }
  if (!RegExp(r'^[A-Za-z0-9._~+/-]+=*$').hasMatch(sessionToken)) {
    throw ArgumentError('Supply a valid app session token.');
  }

  final uri = Uri.https(
    _proxyHost,
    '/api/analyze',
    advice ? {'advice': '1'} : null,
  );
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);

  Future<Map<String, dynamic>> send() async {
    final request = await client.postUrl(uri);
    request.followRedirects = false;
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $sessionToken');
    request.headers.contentType = ContentType('image', 'jpeg');
    request.contentLength = jpeg.length;
    request.add(jpeg);
    final response = await request.close();
    if (response.statusCode != HttpStatus.ok) {
      throw StateError('Gateway rejected the request.');
    }

    final report = jsonDecode(await utf8.decoder.bind(response).join());
    if (report is! Map<String, dynamic> || !report.containsKey('advice') ||
        (report['advice'] != null && report['advice'] is! Map)) {
      throw const FormatException();
    }
    final analysis = report['analysis'];
    if (analysis is! Map || analysis['error_code'] != 'OK' || analysis['code'] != 0) {
      throw const FormatException();
    }
    final data = analysis['data'];
    if (data is! Map || data['product'] != 'skin_analysis_pro' ||
        data['status'] != 'succeeded' || data['result'] is! Map) {
      throw const FormatException();
    }
    return report;
  }

  try {
    return await send().timeout(Duration(minutes: advice ? 9 : 2));
  } catch (_) {
    // Never expose a response body, request URL or session token in errors.
    throw StateError('No report received. Check the task before resubmitting.');
  } finally {
    client.close(force: true);
  }
}
