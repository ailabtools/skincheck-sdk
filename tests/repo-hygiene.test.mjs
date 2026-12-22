import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SkinCheckClient } from '../packages/node/src/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const origin = 'https://www.skincheck.pro';
const prefix = '/api/developer/v1/';
const header = 'skincheck-api-key';
const jpeg = 'image/jpeg';
const MiB = 1024 * 1024;

// Compact expectations for running in a checkout without a network or a second repo.
// The full public specification can also be supplied as a local file.
const operations = {
  analyzeSkinBasic: ['skin-analysis-basic', 'skin_analysis_basic', 2],
  analyzeSkinAdvanced: ['skin-analysis-advanced', 'skin_analysis_advanced', 5],
  analyzeSkinPro: ['skin-analysis-pro', 'skin_analysis_pro', 8],
  createSkincareAdviceTask: ['skincare-advice/tasks', 'skincare_recommendations'],
  createFaceRatingTask: ['face-rating/tasks', 'face_rating', 10],
  createAttractivenessTestTask: ['attractiveness-test/tasks', 'attractiveness_test', 10],
  getTaskStatus: ['tasks/{task_id}'],
  getTaskResult: ['tasks/{task_id}/result'],
};
const maps = [
  'red_area', 'brown_area', 'texture_enhanced_pores', 'texture_enhanced_blackheads',
  'texture_enhanced_oily_area', 'texture_enhanced_lines', 'water_area', 'rough_area',
  'roi_outline_map', 'texture_enhanced_bw', 'right_roi_outline_map', 'left_roi_outline_map',
];
const marks = [
  'wrinkle_mark', 'right_nasolabial_list', 'right_mouth_list', 'right_eye_wrinkle_list',
  'right_crowsfeet_list', 'right_cheek_list', 'left_nasolabial_list', 'left_mouth_list',
  'left_eye_wrinkle_list', 'left_crowsfeet_list', 'left_cheek_list', 'glabella_wrinkle_list',
  'forehead_wrinkle_list', 'dark_circle_outline', 'sensitivity_mark', 'melanin_mark', 'cheekbone_mark',
];
const colors = [
  'pores_color', 'blackhead_color', 'wrinkle_color', 'fine_line_color', 'closed_comedones_color',
  'acne_pustule_color', 'acne_nodule_color', 'acne_color', 'brown_spot_color',
];
const languages = ['en', 'zh-CN', 'zh-TW', 'zh-HK', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'pt', 'vi', 'id'];
const locales = ['de-DE', 'en-US', 'es-ES', 'fr-FR', 'ja-JP', 'ko-KR', 'ru-RU', 'zh-CN', 'zh-TW'];

function checkSpec(file) {
  assert.ok(!basename(file).startsWith('.env'));
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.servers[0].url, origin);
  assert.deepEqual(spec.security, [{ ApiKeyAuth: [] }]);
  const auth = spec.components.securitySchemes.ApiKeyAuth;
  assert.deepEqual([auth.type, auth.in, auth.name], ['apiKey', 'header', header]);
  const schemas = spec.components.schemas;
  assert.equal(Object.keys(spec.paths).length, 8);
  for (const [name, [path, product, limit]] of Object.entries(operations)) {
    const op = spec.paths[prefix + path][product ? 'post' : 'get'];
    assert.equal(op.operationId, name);
    if (!product) continue;
    const content = op.requestBody.content[limit ? 'multipart/form-data' : 'application/json'];
    const schema = schemas[content.schema.$ref.split('/').pop()];
    assert.deepEqual(schema.required, [limit ? 'image' : 'skin_analysis_data']);
    const sample = scenarios.find(s => s.name === name);
    assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(sample.expected[2]).sort());
    if (limit) {
      for (const field of name === 'analyzeSkinPro' ? ['image', 'left_side_image', 'right_side_image'] : ['image']) {
        assert.equal(schema.properties[field]['x-max-bytes'], limit * MiB);
        assert.equal(content.encoding[field].contentType, limit === 10 ? 'image/jpeg, image/png, image/webp' : jpeg);
      }
    }
    const response = schemas[name[0].toUpperCase() + name.slice(1) + 'Response'];
    assert.equal(response.allOf[1].properties.data.properties.product.const, product);
  }
  const advanced = schemas.AdvancedRequest.properties;
  assert.deepEqual(advanced.face_quality_control.enum, [0, 1]);
  assert.deepEqual(advanced.return_rect_confidence.enum, [0, 1]);
  assert.deepEqual(advanced.return_maps.enum, ['red_area']);
  const pro = schemas.ProRequest.properties;
  for (const [field, values] of [[pro.return_maps, maps], [pro.return_marks, marks]]) {
    assert.deepEqual(field.examples.at(-1).split(',').sort(), [...values].sort());
    const options = '(?:' + values.join('|') + ')';
    assert.equal(field.pattern, '^' + options + '(?:,' + options + ')*$');
    assert.match(values.join(','), new RegExp(field.pattern));
  }
  assert.deepEqual(pro.return_side_results.enum, ['jawline_info']);
  assert.deepEqual(Object.keys(pro.roi_outline_color.contentSchema.properties).sort(), [...colors].sort());
  assert.deepEqual(schemas.SkincareAdviceRequest.properties.language.enum, languages);
  assert.deepEqual(schemas.FaceRatingRequest.properties.output_language.enum, locales);
  assert.equal(schemas.AttractivenessTestRequest.properties.aspect_ratio.pattern, '^[0-9]+:[0-9]+$');
  assert.equal(schemas.CompletedTask.properties.result.additionalProperties, true);
}

// The two clients receive the same inputs and responses. Compare the actual encoded
// requests with expected wire fields rather than relying on source-code spelling.
const frame = 'ffd8ffc0000b080100010001011100ffda0008010100003f0000ffd9';
const task = { task_id: 'demo', product: 'skin_analysis_pro', status: 'succeeded', result: { extension: 42 } };
const options = {
  left_side_image: jpeg, right_side_image: jpeg, return_side_results: 'jawline_info',
  return_maps: maps, return_marks: marks, roi_outline_color: Object.fromEntries(colors.map(key => [key, '02Af06'])),
};
const inputs = [
  ['analyzeSkinBasic', {}],
  ['analyzeSkinAdvanced', { face_quality_control: 0, return_rect_confidence: 1, return_maps: 'red_area' }],
  ['analyzeSkinPro', options],
  ...languages.map(language => ['createSkincareAdviceTask', { language }]),
  ...locales.map(output_language => ['createFaceRatingTask', { output_language }]),
  ['createAttractivenessTestTask', { prompt: 'Soft lighting', aspect_ratio: '4:3' }],
  ['getTaskStatus', {}],
  ['getTaskResult', {}],
];

function scenario([name, args]) {
  const [path, product, limit] = operations[name];
  const data = name.startsWith('create') ? { task_id: 'demo', product, status: 'queued' }
    : { ...task, product: product ?? task.product };
  const response = { error_code: 'OK', code: 0, msg: '', data };
  const fields = limit ? { image: jpeg } : product ? { skin_analysis_data: task } : {};
  for (const [key, value] of Object.entries(args)) {
    fields[key] = Array.isArray(value) ? value.join(',') : typeof value === 'number' ? String(value) : value;
  }
  const url = origin + prefix + path.replace('{task_id}', task.task_id);
  return { name, args, response, expected: [product ? 'POST' : 'GET', url, fields] };
}
const scenarios = inputs.map(scenario);
const camel = field => field.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());

if (process.env.SKINCHECK_OPENAPI_PATH) {
  test('local OpenAPI 3.1 document matches the v1 wire contract', () => checkSpec(process.env.SKINCHECK_OPENAPI_PATH));
}

test('Node sends every operation, optional field and language with the expected encoding', async t => {
  const client = new SkinCheckClient({ apiKey: 'test-only' });
  const bytes = Buffer.from(frame, 'hex');
  const requests = [];
  let current;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const request = new Request(url, init);
    assert.equal(request.headers.get(header), 'test-only');
    assert.equal(request.redirect, 'error');
    const fields = {};
    if (init.body instanceof FormData) {
      for (const [key, value] of await request.formData()) {
        if (typeof value !== 'string') {
          assert.deepEqual(Buffer.from(await value.arrayBuffer()), bytes);
          fields[key] = value.type;
        } else fields[key] = key === 'roi_outline_color' ? JSON.parse(value) : value;
      }
    } else if (init.body) {
      assert.match(request.headers.get('content-type'), /^application\/json/);
      Object.assign(fields, await request.json());
    }
    requests.push([request.method, request.url, fields]);
    return Response.json(current.response);
  });
  for (current of scenarios) {
    const { name, args } = current;
    const first = name.startsWith('get') ? task.task_id : name === 'createSkincareAdviceTask' ? task : bytes;
    const opts = Object.fromEntries(Object.entries(args).map(([key, value]) => [camel(key), value === jpeg ? bytes : value]));
    assert.deepEqual(await client[name](first, opts), current.response);
  }
  assert.deepEqual(requests, scenarios.map(s => s.expected));
  for (const [name, [,, limit]] of Object.entries(operations)) {
    if (!limit) continue;
    const large = Buffer.alloc(limit * MiB + 1);
    bytes.copy(large, 0, 0, bytes.length - 2);
    large.writeUInt16BE(0xffd9, large.length - 2);
    await assert.rejects(client[name](large), { code: 'INVALID_IMAGE' });
  }
  assert.equal(requests.length, scenarios.length);
});

// Exercise the Python transport at its real boundary, including multipart decoding.
const pythonProbe = String.raw`
import json, re, sys
from email import policy
from email.parser import BytesParser
sys.path.insert(0, "packages/python/src")
from skincheck import SkinCheckClient, SkinCheckApiError

cases, image, task, limits, header = json.load(sys.stdin)
image = bytes.fromhex(image)
sent = []

def transport(method, url, headers, body, timeout_ms):
    headers = {k.lower(): v for k,v in headers.items()}
    assert headers[header] == "test-only"
    fields = {}
    if body:
        content = headers["content-type"]
        if content.startswith("multipart/form-data"):
            message = BytesParser(policy=policy.default).parsebytes(
                b"Content-Type: " + content.encode() + b"\r\n\r\n" + body)
            for part in message.iter_parts():
                key = part.get_param("name", header="content-disposition")
                value = part.get_payload(decode=True)
                assert key not in fields
                if part.get_filename():
                    assert value == image
                    fields[key] = part.get_content_type()
                else:
                    fields[key] = json.loads(value) if key == "roi_outline_color" else value.decode()
        else:
            assert content.startswith("application/json")
            fields = json.loads(body)
    sent.append([method, url, fields])
    return 200, json.dumps(case["response"]).encode()

with SkinCheckClient("test-only", transport=transport) as client:
    def method(name):
        return getattr(client, re.sub(r"([A-Z])", r"_\1", name).lower())

    for case in cases:
        name = case["name"]
        first = task["task_id"] if name.startswith("get") else task if name == "createSkincareAdviceTask" else image
        opts = {k: image if v == "image/jpeg" else v for k, v in case["args"].items()}
        assert method(name)(first, **opts) == case["response"]
    for name, size in limits.items():
        try:
            method(name)(image[:-2].ljust(size - 1, b"\0") + image[-2:])
        except SkinCheckApiError as exc:
            assert exc.code == "INVALID_IMAGE"
            continue
        raise AssertionError("Oversized upload accepted")
print(json.dumps(sent))
`;

test('Python sends the same requests, preserves extensions and rejects oversized files locally', () => {
  const limits = Object.fromEntries(Object.entries(operations)
    .filter(([, op]) => op[2]).map(([name, op]) => [name, op[2] * MiB]));
  const result = execFileSync('python3', ['-IB', '-c', pythonProbe], {
    cwd: root, input: JSON.stringify([scenarios, frame, task, limits, header]), encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(result), scenarios.map(s => s.expected));
});

test('server examples use the Pro endpoint with a bounded JPEG and no redirects', () => {
  const php = read('examples/php/analyze_skin_pro.php');
  const go = read('examples/go/main.go');
  for (const example of [php, go]) {
    assert.deepEqual(example.match(/https?:\/\/[^"'\s]+/g), [origin + prefix + operations.analyzeSkinPro[0]]);
    for (const value of [header, 'SKINCHECK_API_KEY', '8 * 1024 * 1024', jpeg, '200', '4096', 'error_code', 'code', 'skin_analysis_pro', 'failed', 'succeeded']) {
      assert.ok(example.includes(value), 'Missing Pro contract field ' + value);
    }
  }
  assert.match(php, /CURLOPT_FOLLOWLOCATION\s*=>\s*false/);
  assert.ok(php.includes("CURLOPT_HTTPHEADER => ['" + header + ": ' . $key]"));
  assert.match(php, /'image'\s*=>\s*new CURLStringFile/);
  assert.match(go, /CheckRedirect:[^}]*http\.ErrUseLastResponse/);
  assert.match(go, /Header.Set\("skincheck-api-key", key\)/);
  assert.match(go, /form-data; name="image"/);
});

test('Dart accepts only an application session and posts to a customer gateway', () => {
  const dart = read('examples/flutter-dart/skincheck_proxy_client.dart');
  assert.doesNotMatch(dart, /skincheck[-_.]?api[-_]?key|skincheck\.pro|\/api\/developer|String\.fromEnvironment/i);
  assert.match(dart, /Uri\.https\(/);
  assert.match(dart, /'\/api\/analyze'/);
  assert.match(dart, /followRedirects\s*=\s*false/);
  assert.match(dart, /HttpHeaders.authorizationHeader/);
  assert.match(dart, /8 \* 1024 \* 1024/);
});

function* sources(dir = '') {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name.startsWith('.env') || ['.git', 'node_modules', '.venv', '__pycache__', 'build', 'dist'].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (entry.isFile() && /\.(?:[cm]?[jt]s|py|md|toml|json|go|php|dart)$/.test(path)) yield path;
  }
}

test('packages are dependency free and keep their type declarations', () => {
  const pkg = JSON.parse(read('packages/node/package.json'));
  assert.equal(pkg.name, '@ailabtools/skincheck');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.engines.node, '>=20.9.0');
  assert.equal(pkg.exports['.'].types, pkg.types);
  assert.deepEqual({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }, {});
  const declarations = read('packages/node/src/index.d.ts');
  for (const method of [...Object.keys(operations), 'waitForTask']) assert.ok(declarations.includes(method + '('));
  const py = read('packages/python/pyproject.toml');
  assert.match(py, /^name = "skincheck-sdk"$/m);
  assert.match(py, /^requires-python = ">=3\.10"$/m);
  assert.match(py, /^dependencies = \[\]$/m);
  read('packages/python/src/skincheck/py.typed');
});

test('public source excludes hard-coded secrets, private hosts, local paths and non-English copy', () => {
  const literal = /(?:(?:SkinCheckClient\(\s*|\b(?:api_?key|skincheck[-_]api[-_]key|access_?token|secret|password)["']?\s*[:=]\s*)["'`][^"'\s`]+|\bskincheck[-_]api[-_]key\s*[:=]\s*[A-Za-z0-9._-]+|\bBearer\s+[\w.-]+|BEGIN [A-Z ]*PRIVATE KEY|\b(?:ghp_|github_pat_|sk_live_)[\w-]{12,})/i;
  const local = /(?:\blocalhost\b|\[(?:::1|(?:f[cd]|fe[89ab])[a-f0-9:]+)\]|\b169\.254\.\d+\.\d+\b|\b(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(?:\.\d+){2,3}\b|\.(?:internal|localdomain|lan)\b|\/(?:home\/ubuntu|data\/(?:project|orca))\/)/i;
  for (const path of sources()) {
    const source = read(path);
    assert.ok(!/\p{Script=Han}/u.test(source), 'Non-English source in ' + path);
    const text = path.split(sep).includes('tests') ? source.replace(/(['"])test-only\1/g, "''") : source;
    assert.ok(!literal.test(text), 'Possible credential in ' + path);
    assert.ok(!local.test(text), 'Private address in ' + path);
  }
});
