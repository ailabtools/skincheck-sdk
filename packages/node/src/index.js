import { Buffer } from 'node:buffer';
import { setTimeout as sleep } from 'node:timers/promises';

const products = [
  'skin_analysis_basic', 'skin_analysis_advanced', 'skin_analysis_pro',
  'skincare_recommendations', 'face_rating', 'attractiveness_test',
];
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
const adviceLanguages = ['en', 'zh-CN', 'zh-TW', 'zh-HK', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'pt', 'vi', 'id'];
const outputLanguages = ['de-DE', 'en-US', 'es-ES', 'fr-FR', 'ja-JP', 'ko-KR', 'ru-RU', 'zh-CN', 'zh-TW'];

export class SkinCheckApiError extends Error {
  constructor(code, message, { httpStatus, businessCode } = {}) {
    super(message);
    this.name = 'SkinCheckApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.businessCode = businessCode;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidOption() {
  throw new SkinCheckApiError('INVALID_OPTION', 'Check the option names and allowed values.');
}

function checkFields(options, names) {
  if (!isObject(options) || ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
      Object.keys(options).some(name => !names.includes(name))) invalidOption();
}

function setChoice(form, name, value, choices) {
  if (value === undefined) return;
  if (!choices.includes(value)) invalidOption();
  form.set(name, String(value));
}

function setList(form, name, values, choices) {
  if (values === undefined) return;
  if (!Array.isArray(values) || !values.length) invalidOption();
  for (const value of values) if (!choices.includes(value)) invalidOption();
  form.set(name, values.join(','));
}

function httpsOrigin(value, apiKey) {
  // Check raw syntax before URL can normalize credentials, dot segments or backslashes.
  if (typeof value === 'string' && !value.includes(apiKey) &&
      /^https:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d+)?\/?$/i.test(value) && URL.canParse(value)) {
    const { origin, hostname, port } = new URL(value);
    const host = hostname.replace(/\.$/, '');
    const rawHost = value.slice(8).split(/[/:]/)[0].toLowerCase().replace(/\.$/, '');
    const validHost = host.startsWith('[') || (host === rawHost && host.length <= 253 && host.split('.').every(
      label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
    ));
    if (validHost && port !== '0' && !origin.includes(apiKey)) return origin;
  }
  throw new SkinCheckApiError('INVALID_BASE_URL', 'Use a trusted HTTPS origin for SkinCheck.');
}

function checkTimeout(ms) {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2_147_483_647) {
    throw new SkinCheckApiError('INVALID_TIMEOUT', 'Use a positive timeout in milliseconds.');
  }
}

function deadline(ms, signal) {
  checkTimeout(ms);
  if (signal !== undefined && !(signal instanceof AbortSignal)) invalidOption();
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function interrupted(signal) {
  return signal.reason?.name === 'TimeoutError'
    ? new SkinCheckApiError('TIMEOUT', 'The SkinCheck request timed out.')
    : new SkinCheckApiError('ABORTED', 'The SkinCheck request was canceled.');
}

function invalidImage() {
  throw new SkinCheckApiError('INVALID_IMAGE', 'Check the image format, file size and dimensions.');
}

// Walk JPEG segments by length, so embedded thumbnails cannot supply the dimensions.
function jpegDimensions(bytes) {
  if (bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) invalidImage();
  let dimensions;
  let offset = 2;
  while (offset < bytes.length - 2) {
    if (bytes[offset++] !== 0xff) invalidImage();
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length - 2) invalidImage();
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length - 2) invalidImage();
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (dimensions || size < 11 || size !== 8 + 3 * bytes[offset + 7]) invalidImage();
      dimensions = [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    if (marker === 0xda) {
      if (!dimensions || size < 8 || size !== 6 + 2 * bytes[offset + 2] || offset + size >= bytes.length - 2) invalidImage();
      return dimensions;
    }
    offset += size;
  }
  invalidImage();
}

function webpDimensions(bytes) {
  if (bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString('latin1', 8, 12) !== 'WEBP') invalidImage();
  const size = bytes.readUInt32LE(16);
  if (size + 20 > bytes.length) invalidImage();
  switch (bytes.toString('latin1', 12, 16)) {
    case 'VP8 ':
      if (size < 10 || bytes.readUIntBE(23, 3) !== 0x9d012a) invalidImage();
      return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
    case 'VP8L': {
      if (size < 5 || bytes[20] !== 0x2f) invalidImage();
      const bits = bytes.readUInt32LE(21);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    case 'VP8X':
      if (size !== 10) invalidImage();
      return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
    default:
      invalidImage();
  }
}

function imageInfo(bytes, jpegOnly) {
  if (bytes.readUInt16BE(0) === 0xffd8) return ['jpeg', ...jpegDimensions(bytes)];
  if (jpegOnly) invalidImage();
  if (bytes.length >= 33 && bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452') {
    return ['png', bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'RIFF') {
    return ['webp', ...webpDimensions(bytes)];
  }
  invalidImage();
}

function setImage(form, name, image, maxMB, jpegOnly = true) {
  if (!(image instanceof Uint8Array) || image.byteLength < 4 || image.byteLength > maxMB * 1024 ** 2) {
    invalidImage();
  }
  const bytes = Buffer.from(image);
  const [format, width, height] = imageInfo(bytes, jpegOnly);
  const minimum = jpegOnly ? 201 : 1;
  if (width < minimum || height < minimum || width >= 4096 || height >= 4096) invalidImage();
  const extension = format === 'jpeg' ? 'jpg' : format;
  form.set(name, new Blob([bytes], { type: 'image/' + format }), name + '.' + extension);
}

function validTaskId(id, key) {
  return typeof id === 'string' && id.isWellFormed() && id.trim() && !/\p{Cc}/u.test(id) &&
    id !== '.' && id !== '..' && !id.includes(key);
}

function safeCode(value, fallback, key) {
  return typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) && !value.includes(key)
    ? value : fallback;
}

function invalidResponse() {
  throw new SkinCheckApiError('INVALID_RESPONSE', 'Unexpected SkinCheck response.');
}

function checkEnvelope(body, httpStatus, key, { product, status, taskId }) {
  if (typeof body?.error_code !== 'string' || !Number.isSafeInteger(body.code)) invalidResponse();
  if (body.error_code !== 'OK' || body.code !== 0) {
    const code = body.error_code === 'OK' ? 'BUSINESS_ERROR' : safeCode(body.error_code, 'BUSINESS_ERROR', key);
    throw new SkinCheckApiError(code, 'SkinCheck rejected the request.', { httpStatus, businessCode: body.code });
  }
  const task = body.data;
  if (typeof body.msg !== 'string' || !validTaskId(task?.task_id, key) ||
      !products.includes(task.product) || (product && task.product !== product) ||
      (taskId && task.task_id !== taskId)) invalidResponse();
  if (task.status === 'failed') {
    const code = safeCode(task.error?.code, 'TASK_FAILED', key);
    throw new SkinCheckApiError(code, 'The SkinCheck task failed.', { httpStatus });
  }
  if (!['queued', 'processing', 'succeeded'].includes(task.status) ||
      (status && task.status !== status) || (status === 'succeeded' && !isObject(task.result))) {
    invalidResponse();
  }
  return body;
}

export class SkinCheckClient {
  #apiKey;
  #origin;
  #timeoutMs;

  constructor(config = {}) {
    checkFields(config, ['apiKey', 'baseUrl', 'timeoutMs']);
    const { apiKey, baseUrl = 'https://www.skincheck.pro', timeoutMs = 90000 } = config;
    if (typeof apiKey !== 'string' || !/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new SkinCheckApiError('MISSING_KEY', 'Set a valid API key on the server.');
    }
    this.#apiKey = apiKey;
    this.#origin = httpsOrigin(baseUrl, apiKey);
    checkTimeout(timeoutMs);
    this.#timeoutMs = timeoutMs;
  }

  async #request(path, { body, signal, ...expected }) {
    const url = this.#origin + '/api/developer/v1/' + path;
    if (url.includes(this.#apiKey)) {
      throw new SkinCheckApiError('INVALID_URL', 'A credential cannot appear in a request URL.');
    }
    const limit = deadline(this.#timeoutMs, signal);
    const headers = { 'skincheck-api-key': this.#apiKey };
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    let response;
    let envelope;
    try {
      limit.throwIfAborted();
      response = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers, body, signal: limit, redirect: 'error', cache: 'no-store',
      });
      if (response.ok) {
        envelope = await response.json();
      } else {
        // Release the connection without echoing the server's error page.
        await response.body?.cancel().catch(() => {});
      }
      limit.throwIfAborted();
    } catch (error) {
      if (limit.aborted) throw interrupted(limit);
      if (error instanceof SyntaxError) invalidResponse();
      // Transport errors and server messages may contain private request data.
      throw new SkinCheckApiError('NETWORK_ERROR', 'Unable to reach SkinCheck.');
    }
    if (!response.ok) {
      throw new SkinCheckApiError('HTTP_ERROR', 'SkinCheck returned an HTTP error.', {
        httpStatus: response.status,
      });
    }
    return checkEnvelope(envelope, response.status, this.#apiKey, expected);
  }

  async analyzeSkinBasic(image, options = {}) {
    checkFields(options, ['signal']);
    const body = new FormData();
    setImage(body, 'image', image, 2);
    return this.#request('skin-analysis-basic', {
      body, signal: options.signal, product: 'skin_analysis_basic', status: 'succeeded',
    });
  }

  async analyzeSkinAdvanced(image, options = {}) {
    checkFields(options, ['signal', 'faceQualityControl', 'returnRectConfidence', 'returnMaps']);
    const body = new FormData();
    setImage(body, 'image', image, 5);
    setChoice(body, 'face_quality_control', options.faceQualityControl, [0, 1]);
    setChoice(body, 'return_rect_confidence', options.returnRectConfidence, [0, 1]);
    setChoice(body, 'return_maps', options.returnMaps, ['red_area']);
    return this.#request('skin-analysis-advanced', {
      body, signal: options.signal, product: 'skin_analysis_advanced', status: 'succeeded',
    });
  }

  async analyzeSkinPro(image, options = {}) {
    checkFields(options, [
      'signal', 'leftSideImage', 'rightSideImage', 'returnSideResults', 'returnMaps', 'returnMarks', 'roiOutlineColor',
    ]);
    const { leftSideImage, rightSideImage, returnSideResults, roiOutlineColor } = options;
    const body = new FormData();
    setImage(body, 'image', image, 8);
    if (leftSideImage !== undefined) setImage(body, 'left_side_image', leftSideImage, 8);
    if (rightSideImage !== undefined) setImage(body, 'right_side_image', rightSideImage, 8);
    if (returnSideResults !== undefined && !leftSideImage && !rightSideImage) invalidOption();
    setChoice(body, 'return_side_results', returnSideResults, ['jawline_info']);
    setList(body, 'return_maps', options.returnMaps, maps);
    setList(body, 'return_marks', options.returnMarks, marks);
    if (roiOutlineColor !== undefined) {
      checkFields(roiOutlineColor, colors);
      for (const value of Object.values(roiOutlineColor)) {
        if (typeof value !== 'string' || !/^[\da-f]{6}$/i.test(value)) invalidOption();
      }
      body.set('roi_outline_color', JSON.stringify(roiOutlineColor));
    }
    return this.#request('skin-analysis-pro', {
      body, signal: options.signal, product: 'skin_analysis_pro', status: 'succeeded',
    });
  }

  async createSkincareAdviceTask(proData, options = {}) {
    checkFields(options, ['signal', 'language']);
    const { language, signal } = options;
    if (language !== undefined && !adviceLanguages.includes(language)) invalidOption();
    let body;
    try {
      if (validTaskId(proData?.task_id, this.#apiKey) && proData.product === 'skin_analysis_pro' &&
          proData.status === 'succeeded' && isObject(proData.result)) {
        body = JSON.stringify({ skin_analysis_data: proData, language });
      }
    } catch {
      // Reject non-JSON input without exposing serialization errors.
    }
    if (!body) {
      throw new SkinCheckApiError('INVALID_PRO_DATA', 'Supply the complete data object from a successful Pro response.');
    }
    return this.#request('skincare-advice/tasks', {
      body, signal, product: 'skincare_recommendations', status: 'queued',
    });
  }

  async createFaceRatingTask(image, options = {}) {
    checkFields(options, ['signal', 'outputLanguage']);
    const body = new FormData();
    setImage(body, 'image', image, 10, false);
    setChoice(body, 'output_language', options.outputLanguage, outputLanguages);
    return this.#request('face-rating/tasks', {
      body, signal: options.signal, product: 'face_rating', status: 'queued',
    });
  }

  async createAttractivenessTestTask(image, options = {}) {
    checkFields(options, ['signal', 'prompt', 'aspectRatio']);
    const { prompt, aspectRatio, signal } = options;
    const body = new FormData();
    setImage(body, 'image', image, 10, false);
    if (prompt !== undefined) {
      if (typeof prompt !== 'string' || !prompt.isWellFormed()) invalidOption();
      body.set('prompt', prompt);
    }
    if (aspectRatio !== undefined) {
      if (typeof aspectRatio !== 'string' || !/^\d+:\d+$/.test(aspectRatio)) invalidOption();
      body.set('aspect_ratio', aspectRatio);
    }
    return this.#request('attractiveness-test/tasks', {
      body, signal, product: 'attractiveness_test', status: 'queued',
    });
  }

  #readTask(taskId, options, result) {
    checkFields(options, ['signal']);
    if (!validTaskId(taskId, this.#apiKey)) {
      throw new SkinCheckApiError('INVALID_TASK_ID', 'Supply the task ID returned by SkinCheck.');
    }
    const segment = encodeURIComponent(taskId).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return this.#request('tasks/' + segment + (result ? '/result' : ''), {
      signal: options.signal, taskId, status: result ? 'succeeded' : undefined,
    });
  }

  async getTaskStatus(taskId, options = {}) {
    return this.#readTask(taskId, options, false);
  }

  async getTaskResult(taskId, options = {}) {
    return this.#readTask(taskId, options, true);
  }

  async waitForTask(taskId, options = {}) {
    checkFields(options, ['signal', 'timeoutMs', 'intervalMs']);
    const { intervalMs = 2500, timeoutMs = 360000 } = options;
    if (!Number.isInteger(intervalMs) || intervalMs < 2000 || intervalMs > 5000) {
      throw new SkinCheckApiError('INVALID_INTERVAL', 'Poll at intervals of 2000 to 5000 ms.');
    }
    // One deadline covers status requests, delays and the final result request.
    const signal = deadline(timeoutMs, options.signal);
    while (true) {
      const { data } = await this.getTaskStatus(taskId, { signal });
      if (data.status === 'succeeded') return this.getTaskResult(taskId, { signal });
      try {
        await sleep(intervalMs, undefined, { signal });
      } catch {
        throw interrupted(signal);
      }
    }
  }
}
