<?php
// Run on a server with PHP 8.1+ and ext-curl. Each submission may incur a charge.
declare(strict_types=1);

const MAX_BYTES = 8 * 1024 * 1024;
const ENDPOINT = 'https://www.skincheck.pro/api/developer/v1/skin-analysis-pro';

function fail(string $message): never
{
    fwrite(STDERR, $message . PHP_EOL);
    exit(1);
}

function safeCode(mixed $value, string $key, string $fallback): string
{
    return is_string($value) && $value !== 'OK' && preg_match('/^[A-Za-z][A-Za-z0-9_]{0,63}$/D', $value)
        && !str_contains($value, $key) ? $value : $fallback;
}

if (PHP_SAPI !== 'cli') {
    exit(1);
}
if ($argc !== 2) {
    fail('Run php analyze_skin_pro.php portrait.jpg');
}
$key = getenv('SKINCHECK_API_KEY');
if (!$key || !preg_match('/^[!-~]+$/D', $key)) {
    fail('Set SKINCHECK_API_KEY on the server.');
}

// Read a bounded local file and send exactly the bytes we checked.
$path = @realpath($argv[1]);
if (!$path || !is_file($path)) {
    fail('Supply a local JPEG file.');
}
$jpeg = @file_get_contents($path, false, null, 0, MAX_BYTES + 1);
if (!$jpeg || strlen($jpeg) > MAX_BYTES) {
    fail('Supply a readable JPEG up to 8 MiB.');
}
$info = @getimagesizefromstring($jpeg);
if (!$info || $info[2] !== IMAGETYPE_JPEG || $info['mime'] !== 'image/jpeg'
    || $info[0] <= 200 || $info[0] >= 4096 || $info[1] <= 200 || $info[1] >= 4096) {
    fail('Each JPEG dimension must be 201 to 4095 pixels.');
}

$curl = curl_init(ENDPOINT);
if (!$curl || !curl_setopt_array($curl, [
    CURLOPT_HTTPHEADER => ['skincheck-api-key: ' . $key],
    CURLOPT_POSTFIELDS => ['image' => new CURLStringFile($jpeg, 'portrait.jpg', 'image/jpeg')],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_TIMEOUT => 90,
])) {
    fail('Could not prepare the request.');
}
$body = curl_exec($curl);
if ($body === false) {
    fail('Request interrupted. Check the task before resubmitting.');
}
$httpStatus = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
if ($httpStatus !== 200) {
    fail("HTTP error $httpStatus");
}

// An HTTP 200 response can still contain a business error or a failed task.
$response = json_decode($body);
if (!is_string($response->error_code ?? null) || !is_int($response->code ?? null)) {
    fail('Unexpected response.');
}
if ($response->error_code !== 'OK' || $response->code !== 0) {
    fail(safeCode($response->error_code, $key, 'BUSINESS_ERROR'));
}
$data = $response->data ?? null;
if (($data->status ?? null) === 'failed') {
    fail(safeCode($data->error->code ?? null, $key, 'TASK_FAILED'));
}
if (($data->status ?? null) !== 'succeeded' || ($data->product ?? null) !== 'skin_analysis_pro'
    || !is_string($data->task_id ?? null) || trim($data->task_id) === ''
    || !is_object($data->result ?? null)) {
    fail('Unexpected Pro result.');
}

// Use $data->result privately. Keep $data intact if requesting advice.
echo "Pro analysis succeeded.\n";
