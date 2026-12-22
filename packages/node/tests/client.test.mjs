import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect } from 'node:util';
import { SkinCheckApiError, SkinCheckClient } from '@ailabtools/skincheck';

const apiKey = 'test-only';
const client = new SkinCheckClient({ apiKey });
const api = 'https://www.skincheck.pro/api/developer/v1/';
const success = (product, status, fields = {}) => ({
  error_code: 'OK', code: 0, msg: '', extra: true,
  data: { task_id: 'task-1', product, status, ...fields },
});
const analysis = edition => success('skin_analysis_' + edition, 'succeeded', {
  result: { result: { custom: [1, 2] }, extra: null }, created_at: 1, extension: true,
});
const advice = (status, fields) => success('skincare_recommendations', status, fields);
const pro = analysis('pro');
const face = success('face_rating', 'queued');
const attractiveness = success('attractiveness_test', 'queued');

// Synthetic headers for exercising metadata checks without storing portraits.
function jpeg(width = 256, height = 256, size = 28) {
  const bytes = Buffer.alloc(size);
  bytes.write('ffd8ffc0000b080100010001011100ffda0008010100003f0000', 'hex');
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  bytes.writeUInt16BE(0xffd9, size - 2);
  return bytes;
}

function png(width = 64, height = 64) {
  const bytes = Buffer.alloc(33);
  bytes.write('89504e470d0a1a0a0000000d49484452', 'hex');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function webp(variant, width = 64, height = 64) {
  const bytes = Buffer.alloc(30);
  bytes.write('RIFF');
  bytes.writeUInt32LE(22, 4);
  bytes.write('WEBP' + variant, 8);
  bytes.writeUInt32LE(10, 16);
  if (variant === 'VP8X') {
    bytes.writeUIntLE(width - 1, 24, 3);
    bytes.writeUIntLE(height - 1, 27, 3);
  } else if (variant === 'VP8L') {
    bytes[20] = 0x2f;
    bytes.writeUInt32LE((height - 1) * 16384 + width - 1, 21);
  } else {
    bytes.write('9d012a', 23, 'hex');
    bytes.writeUInt16LE(width, 26);
    bytes.writeUInt16LE(height, 28);
  }
  return bytes;
}

function mockApi(t, ...replies) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    const reply = replies.shift();
    if (typeof reply === 'function') return reply(init);
    return reply instanceof Response ? reply : Response.json(reply);
  });
  t.after(() => {
    assert.equal(replies.length, 0);
    for (const call of calls) {
      assert.equal(call.headers['skincheck-api-key'], apiKey);
      assert.equal(call.redirect, 'error');
      assert.equal(call.cache, 'no-store');
      assert.ok(call.signal instanceof AbortSignal);
      assert.ok(!call.url.includes(apiKey));
    }
  });
  return calls;
}

function apiError(code, fields = {}) {
  return error => {
    assert.ok(error instanceof SkinCheckApiError);
    assert.equal(error.code, code);
    assert.ok(!inspect(error).includes(apiKey));
    assert.ok(!JSON.stringify(error).includes(apiKey));
    for (const [key, expected] of Object.entries(fields)) assert.equal(error[key], expected);
    return true;
  };
}

test('all three analyses use multipart JPEG, keep full envelopes and encode options', async t => {
  const basic = analysis('basic');
  const advanced = analysis('advanced');
  const calls = mockApi(t, basic, advanced, pro);
  assert.deepEqual(await client.analyzeSkinBasic(new Uint8Array(jpeg())), basic);
  assert.deepEqual(await client.analyzeSkinAdvanced(jpeg(), {
    faceQualityControl: 0, returnRectConfidence: 1, returnMaps: 'red_area',
  }), advanced);
  const roiOutlineColor = { pores_color: 'aaB123', wrinkle_color: '000000' };
  assert.deepEqual(await client.analyzeSkinPro(jpeg(), {
    leftSideImage: jpeg(201), rightSideImage: jpeg(4095), returnSideResults: 'jawline_info',
    returnMaps: ['brown_area', 'left_roi_outline_map'], returnMarks: ['wrinkle_mark', 'cheekbone_mark'],
    roiOutlineColor,
  }), pro);
  assert.deepEqual(calls.map(c => c.url), ['basic', 'advanced', 'pro'].map(s => api + 'skin-analysis-' + s));
  for (const { body, method, headers } of calls) {
    assert.equal(method, 'POST');
    assert.deepEqual(headers, { 'skincheck-api-key': apiKey });
    assert.equal(body.get('image').type, 'image/jpeg');
    assert.deepEqual(Buffer.from(await body.get('image').arrayBuffer()), jpeg());
  }
  assert.deepEqual([...calls[0].body.keys()], ['image']);
  assert.equal(calls[1].body.get('face_quality_control'), '0');
  assert.equal(calls[1].body.get('return_rect_confidence'), '1');
  assert.equal(calls[1].body.get('return_maps'), 'red_area');
  const form = calls[2].body;
  assert.deepEqual(Buffer.from(await form.get('left_side_image').arrayBuffer()), jpeg(201));
  assert.deepEqual(Buffer.from(await form.get('right_side_image').arrayBuffer()), jpeg(4095));
  assert.equal(form.get('return_side_results'), 'jawline_info');
  assert.equal(form.get('return_maps'), 'brown_area,left_roi_outline_map');
  assert.equal(form.get('return_marks'), 'wrinkle_mark,cheekbone_mark');
  assert.deepEqual(JSON.parse(form.get('roi_outline_color')), roiOutlineColor);
});

test('each image endpoint accepts the inclusive byte limit', async t => {
  const calls = mockApi(t, analysis('basic'), analysis('advanced'), pro, face, attractiveness);
  for (const [method, mb] of [
    ['analyzeSkinBasic', 2], ['analyzeSkinAdvanced', 5], ['analyzeSkinPro', 8],
    ['createFaceRatingTask', 10], ['createAttractivenessTestTask', 10],
  ]) {
    const size = mb * 1024 ** 2;
    await client[method](jpeg(256, 256, size));
    assert.equal(calls.at(-1).body.get('image').size, size);
  }
});

test('advice sends complete Pro data and polls through a partial result', async t => {
  const result = advice('succeeded', { result: { status: 'partial', guidance: [], extension: null } });
  const calls = mockApi(t, advice('queued'), advice('processing'), advice('succeeded'), result);
  const { data } = await client.createSkincareAdviceTask(pro.data, { language: 'zh-HK' });
  assert.deepEqual(await client.waitForTask(data.task_id, { intervalMs: 2000 }), result);
  assert.deepEqual(calls.map(c => c.url), ['skincare-advice/tasks', 'tasks/task-1', 'tasks/task-1',
    'tasks/task-1/result'].map(path => api + path));
  assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'GET', 'GET']);
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].body), { skin_analysis_data: pro.data, language: 'zh-HK' });
});

test('portrait tasks detect MIME type and preserve options', async t => {
  const calls = mockApi(t, face, attractiveness, face, face, face);
  assert.deepEqual(await client.createFaceRatingTask(png(), { outputLanguage: 'ru-RU' }), face);
  assert.deepEqual(await client.createAttractivenessTestTask(webp('VP8X'), {
    prompt: 'Simple', aspectRatio: '4:5',
  }), attractiveness);
  for (const bytes of [jpeg(1, 1), webp('VP8L'), webp('VP8 ')]) await client.createFaceRatingTask(bytes);
  assert.equal(calls[0].url, api + 'face-rating/tasks');
  assert.equal(calls[1].url, api + 'attractiveness-test/tasks');
  assert.equal(calls[0].body.get('output_language'), 'ru-RU');
  assert.equal(calls[1].body.get('aspect_ratio'), '4:5');
  assert.equal(calls[1].body.get('prompt'), 'Simple');
  assert.deepEqual(calls.map(c => c.body.get('image').type),
    ['image/png', 'image/webp', 'image/jpeg', 'image/webp', 'image/webp']);
  assert.deepEqual([...calls[2].body.keys()], ['image']);
});

test('bad signatures, dimensions and per-file sizes fail locally', async t => {
  const calls = mockApi(t);
  for (const image of [null, [], Buffer.alloc(0), png(), webp('VP8X'), jpeg(200), jpeg(4096),
    jpeg(256, 200), jpeg(256, 4096), jpeg(256, 256, 27), jpeg().subarray(0, -1), Buffer.from('ffd8ffffd9', 'hex')]) {
    await assert.rejects(client.analyzeSkinBasic(image), apiError('INVALID_IMAGE'));
  }
  for (const image of [png(0), png(4096), png().subarray(0, 32), webp('VP8 ', 4096),
    webp('VP8X', 1, 4096), webp('VP8L', 4096), webp('VP8L').subarray(0, -1), Buffer.alloc(40)]) {
    await assert.rejects(client.createFaceRatingTask(image), apiError('INVALID_IMAGE'));
  }
  const oversized = mb => jpeg(256, 256, mb * 1024 ** 2 + 1);
  await assert.rejects(client.analyzeSkinBasic(oversized(2)), apiError('INVALID_IMAGE'));
  await assert.rejects(client.analyzeSkinAdvanced(oversized(5)), apiError('INVALID_IMAGE'));
  await assert.rejects(client.analyzeSkinPro(oversized(8)), apiError('INVALID_IMAGE'));
  await assert.rejects(client.analyzeSkinPro(jpeg(), { leftSideImage: png() }), apiError('INVALID_IMAGE'));
  await assert.rejects(client.analyzeSkinPro(jpeg(), { rightSideImage: oversized(8) }), apiError('INVALID_IMAGE'));
  await assert.rejects(client.createFaceRatingTask(oversized(10)), apiError('INVALID_IMAGE'));
  await assert.rejects(client.createAttractivenessTestTask(oversized(10)), apiError('INVALID_IMAGE'));
  assert.equal(calls.length, 0);
});

test('invalid or misplaced options never reach a paid endpoint', async t => {
  const calls = mockApi(t);
  for (const options of [{ faceQualityControl: false }, { returnRectConfidence: 2 }, { returnMaps: 'brown_area' }]) {
    await assert.rejects(client.analyzeSkinAdvanced(jpeg(), options), apiError('INVALID_OPTION'));
  }
  for (const options of [{ returnSideResults: 'jawline_info' }, { rightSideImage: jpeg(), returnSideResults: 'all' },
    { returnMaps: [] }, { returnMaps: 'red_area' }, { returnMarks: ['red_area'] }, { returnMaps: ['wrinkle_mark'] },
    { roiOutlineColor: { invalid: '123456' } }, { roiOutlineColor: { acne_color: '#eeeeee' } }, { return_maps: [] }]) {
    await assert.rejects(client.analyzeSkinPro(jpeg(), options), apiError('INVALID_OPTION'));
  }
  for (const data of [pro, pro.data.task_id, analysis('advanced').data, { ...pro.data, result: [] },
    { ...pro.data, status: 'failed' }, { ...pro.data, task_id: '' }, { ...pro.data, extension: 1n }]) {
    await assert.rejects(client.createSkincareAdviceTask(data), apiError('INVALID_PRO_DATA'));
  }
  await assert.rejects(client.createSkincareAdviceTask(pro.data, { language: 'en-US' }), apiError('INVALID_OPTION'));
  await assert.rejects(client.createFaceRatingTask(jpeg(), { outputLanguage: 'en' }), apiError('INVALID_OPTION'));
  for (const options of [{ prompt: 42 }, { aspectRatio: '4/5' }]) {
    await assert.rejects(client.createAttractivenessTestTask(jpeg(), options), apiError('INVALID_OPTION'));
  }
  assert.equal(calls.length, 0);
});

test('only HTTPS origins are accepted and task IDs stay within one segment', async t => {
  const id = 'task/%?x=#';
  const calls = mockApi(t, advice('processing', { task_id: id }));
  for (const baseUrl of ['', 'http://example.org', 'https:///example.org', 'https://example.org/a/..',
    'https://a@b', 'https://@host', 'https://host?', 'https://host/#', 'https://bad..host', 'https://bad_host',
    'https://host:65536', 'https://127.1', 'https://0xff', 'https://-host', 'https://host\\a', 'https://' + apiKey + '.example.org']) {
    assert.throws(() => new SkinCheckClient({ apiKey, baseUrl }), apiError('INVALID_BASE_URL'));
  }
  for (const value of [undefined, '', ' ', apiKey + '\n']) {
    assert.throws(() => new SkinCheckClient({ apiKey: value }), apiError('MISSING_KEY'));
  }
  for (const taskId of [' ', '..', '.', apiKey, null, 'task\n1', '\ud800']) {
    await assert.rejects(client.getTaskStatus(taskId), apiError('INVALID_TASK_ID'));
  }
  assert.ok(!inspect(client).includes(apiKey));
  await new SkinCheckClient({ apiKey, baseUrl: 'https://example.org:8080/' }).getTaskStatus(id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.org:8080/api/developer/v1/tasks/task%2F%25%3Fx%3D%23');
});

test('both HTTP 200 business signals and nested task failures are checked safely', async t => {
  const error = { error_code: 'ERROR_PARAM', code: 401, msg: apiKey, data: null };
  const failure = code => advice('failed', { error: { code } });
  const calls = mockApi(t, error, { ...error, code: 0 }, { ...error, error_code: 'OK' },
    { ...error, error_code: apiKey }, failure('queue_timeout'), failure(apiKey),
    success('skin_analysis_pro', 'failed', { error: { code: 'analysis_failed' } }));
  await assert.rejects(client.analyzeSkinBasic(jpeg()), apiError('ERROR_PARAM', { businessCode: 401, httpStatus: 200 }));
  await assert.rejects(client.getTaskStatus('task-1'), apiError('ERROR_PARAM', { businessCode: 0 }));
  await assert.rejects(client.getTaskStatus('task-1'), apiError('BUSINESS_ERROR'));
  await assert.rejects(client.getTaskStatus('task-1'), apiError('BUSINESS_ERROR'));
  await assert.rejects(client.waitForTask('task-1'), apiError('queue_timeout'));
  await assert.rejects(client.getTaskResult('task-1'), apiError('TASK_FAILED'));
  await assert.rejects(client.analyzeSkinPro(jpeg()), apiError('analysis_failed'));
  assert.equal(calls.length, 7);
});

test('rejects failures that belong to another task or product', async t => {
  const failure = advice('failed', { error: { code: 'queue_timeout' } });
  const calls = mockApi(t, failure, failure);
  await assert.rejects(client.waitForTask('another-task'), apiError('INVALID_RESPONSE'));
  await assert.rejects(client.analyzeSkinPro(jpeg()), apiError('INVALID_RESPONSE'));
  assert.equal(calls.length, 2);
});

test('transport failures, redirects and malformed envelopes do not trigger retries', async t => {
  const unavailable = new Response(apiKey, { status: 503 });
  const calls = mockApi(t, () => { throw new Error(apiKey); }, unavailable,
    Response.redirect('https://example.org/'), new Response('invalid'), {}, { ...face, msg: undefined },
    advice('succeeded', { task_id: 'other' }), advice('processing'), advice('succeeded'), analysis('basic'), pro);
  await assert.rejects(client.analyzeSkinPro(jpeg()), apiError('NETWORK_ERROR'));
  await assert.rejects(client.analyzeSkinPro(jpeg()), apiError('HTTP_ERROR', { httpStatus: 503 }));
  assert.ok(unavailable.bodyUsed);
  await assert.rejects(client.analyzeSkinPro(jpeg()), apiError('HTTP_ERROR', { httpStatus: 302 }));
  for (let i = 0; i < 4; i++) await assert.rejects(client.getTaskStatus('task-1'), apiError('INVALID_RESPONSE'));
  await assert.rejects(client.getTaskResult('task-1'), apiError('INVALID_RESPONSE'));
  await assert.rejects(client.getTaskResult('task-1'), apiError('INVALID_RESPONSE'));
  await assert.rejects(client.analyzeSkinPro(jpeg()), apiError('INVALID_RESPONSE'));
  await assert.rejects(client.createFaceRatingTask(jpeg()), apiError('INVALID_RESPONSE'));
  assert.equal(calls.length, 11);
});

function pending({ signal }) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 1000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

test('polling deadlines include delays and result retrieval, and signals cancel uploads and polling', async t => {
  const controller = new AbortController();
  const calls = mockApi(t, advice('queued'), advice('succeeded'), pending, pending, init => {
    setImmediate(() => controller.abort(new Error(apiKey)));
    return pending(init);
  });
  for (const intervalMs of [1999, 5001, 2500.5]) {
    await assert.rejects(client.waitForTask('task-1', { intervalMs }), apiError('INVALID_INTERVAL'));
  }
  await assert.rejects(client.waitForTask('task-1', { timeoutMs: 0 }), apiError('INVALID_TIMEOUT'));
  await assert.rejects(client.analyzeSkinPro(jpeg(), { signal: AbortSignal.abort(apiKey) }), apiError('ABORTED'));
  assert.equal(calls.length, 0);
  await assert.rejects(client.waitForTask('task-1', { timeoutMs: 30 }), apiError('TIMEOUT'));
  await assert.rejects(client.waitForTask('task-1', { timeoutMs: 30, intervalMs: 5000 }), apiError('TIMEOUT'));
  assert.equal(calls[2].url, api + 'tasks/task-1/result');
  const short = new SkinCheckClient({ apiKey, timeoutMs: 30 });
  await assert.rejects(short.createFaceRatingTask(jpeg()), apiError('TIMEOUT'));
  await assert.rejects(client.waitForTask('task-1', { signal: controller.signal }), apiError('ABORTED'));
  assert.equal(calls.length, 5);
});
