"""Offline transport and protocol tests using synthetic image headers."""

import io
import json
import struct
import sys
import unittest
from email.message import Message
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from threading import Event
from types import MappingProxyType
from unittest.mock import Mock, patch
from urllib.error import URLError
from urllib.response import addinfourl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from skincheck import SkinCheckApiError, SkinCheckClient

KEY = "test-only"
BASE = "https://www.skincheck.pro/api/developer/v1/"
ADVICE = "skincare_recommendations"
PRO = "skin_analysis_pro"
MB = 1024 * 1024


def jpeg(width=256, height=256):
    return (bytes.fromhex("ffd8 ffc0 000b 08") + struct.pack(">HH", height, width)
            + bytes.fromhex("01 011100 ffda 0008 01 0100 003f00 00 ffd9"))


def png(width=256, height=256):
    return (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
            + struct.pack(">II", width, height) + bytes.fromhex("080200000000000000"))


def webp(chunk, header):
    payload = b"WEBP" + chunk + struct.pack("<I", len(header)) + header
    return b"RIFF" + struct.pack("<I", len(payload)) + payload


def success(product=ADVICE, status="queued", task_id="a", **extra):
    return {
        "error_code": "OK", "code": 0, "msg": "", "hasnext": 0, "extension": True,
        "data": {"task_id": task_id, "product": product, "status": status, **extra},
    }


def reply(data):
    return 200, json.dumps(data).encode()


ANALYSIS = success(PRO, "succeeded", task_id="pro", created_at=10,
                   result={"result": {"future": [1]}}, extra={"unknown": True})


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.transport = Mock()
        self.client = SkinCheckClient(KEY, transport=self.transport)

    def assert_error(self, code, fn, *args, **kwargs):
        with self.assertRaises(SkinCheckApiError) as caught:
            fn(*args, **kwargs)
        error = caught.exception
        self.assertEqual(error.code, code)
        self.assertNotIn(KEY, repr(error) + repr(vars(error)))
        self.assertIsNone(error.__context__)
        self.assertIsNone(error.__cause__)
        return error

    def form(self, path):
        method, url, headers, body, timeout = self.transport.call_args.args
        self.assertEqual((method, url, timeout), ("POST", BASE + path, 90000))
        self.assertEqual(headers["skincheck-api-key"], KEY)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn(KEY.encode(), body)
        message = BytesParser(policy=default).parsebytes(
            b"Content-Type: " + headers["Content-Type"].encode() + b"\r\n\r\n" + body
        )
        self.assertEqual(message.get_content_type(), "multipart/form-data")
        parts = list(message.iter_parts())
        fields = {part.get_param("name", header="content-disposition"): part for part in parts}
        self.assertEqual(len(fields), len(parts))
        return fields

    def test_basic_and_advanced(self):
        basic = success("skin_analysis_basic", "succeeded", result={})
        advanced = success("skin_analysis_advanced", "succeeded", result={"warning": []})
        self.transport.side_effect = [reply(basic), reply(advanced)]
        self.assertEqual(self.client.analyze_skin_basic(jpeg()), basic)
        self.assertEqual(set(self.form("skin-analysis-basic")), {"image"})
        out = self.client.analyze_skin_advanced(
            jpeg(), face_quality_control=0, return_rect_confidence=1, return_maps="red_area"
        )
        self.assertEqual(out, advanced)
        fields = self.form("skin-analysis-advanced")
        self.assertEqual(fields["face_quality_control"].get_payload(), "0")
        self.assertEqual(fields["return_rect_confidence"].get_payload(), "1")
        self.assertEqual(fields["return_maps"].get_payload(), "red_area")

    def test_pro_side_images_and_annotations(self):
        self.transport.return_value = reply(ANALYSIS)
        colors = {"pores_color": "01EFcd", "acne_color": "ff0000"}
        result = self.client.analyze_skin_pro(
            jpeg(), left_side_image=jpeg(201), right_side_image=jpeg(4095),
            return_side_results="jawline_info", return_maps=["red_area", "right_roi_outline_map"],
            return_marks=["wrinkle_mark", "left_eye_wrinkle_list"], roi_outline_color=colors,
        )
        self.assertEqual(result, ANALYSIS)
        fields = self.form("skin-analysis-pro")
        for name, width in (("image", 256), ("left_side_image", 201), ("right_side_image", 4095)):
            self.assertEqual(fields[name].get_payload(decode=True), jpeg(width))
            self.assertEqual(fields[name].get_content_type(), "image/jpeg")
        self.assertEqual(fields["return_marks"].get_payload(), "wrinkle_mark,left_eye_wrinkle_list")
        self.assertEqual(fields["return_maps"].get_payload(), "red_area,right_roi_outline_map")
        self.assertEqual(fields["return_side_results"].get_payload(), "jawline_info")
        self.assertEqual(json.loads(fields["roi_outline_color"].get_payload()), colors)

    def test_advice_preserves_complete_pro_data(self):
        self.transport.return_value = reply(success())
        self.assertEqual(
            self.client.create_skincare_advice_task(ANALYSIS["data"], language="zh-HK"), success()
        )
        method, url, headers, body, _ = self.transport.call_args.args
        self.assertEqual((method, url), ("POST", BASE + "skincare-advice/tasks"))
        self.assertEqual(headers["skincheck-api-key"], KEY)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(json.loads(body), {"skin_analysis_data": ANALYSIS["data"], "language": "zh-HK"})

    def test_portrait_task_formats_and_prompt(self):
        face = success("face_rating")
        self.transport.return_value = reply(face)
        for image, mime in [
            (jpeg(100), "image/jpeg"), (png(1, 4095), "image/png"),
            (webp(b"VP8 ", bytes.fromhex("000000 9d012a 0001 0001")), "image/webp"),
            (webp(b"VP8X", bytes(10)), "image/webp"),
            (webp(b"VP8L", b"\x2f" + bytes(5)), "image/webp"),
        ]:
            self.assertEqual(self.client.create_face_rating_task(image, output_language="en-US"), face)
            fields = self.form("face-rating/tasks")
            self.assertEqual(fields["image"].get_content_type(), mime)
            self.assertEqual(fields["image"].get_payload(decode=True), image)
            self.assertEqual(fields["output_language"].get_payload(), "en-US")
        task = success("attractiveness_test")
        self.transport.return_value = reply(task)
        prompt = "Even lighting \u2600"
        out = self.client.create_attractiveness_test_task(png(), aspect_ratio="9:16", prompt=prompt)
        self.assertEqual(out, task)
        fields = self.form("attractiveness-test/tasks")
        self.assertEqual(fields["aspect_ratio"].get_payload(), "9:16")
        self.assertEqual(fields["prompt"].get_payload(decode=True), prompt.encode())

    def test_invalid_options_never_submit(self):
        for opts in [
            {"face_quality_control": True}, {"return_rect_confidence": 2}, {"return_maps": "water_area"},
        ]:
            self.assert_error("INVALID_OPTION", self.client.analyze_skin_advanced, jpeg(), **opts)
        for opts in [
            {"return_maps": []}, {"return_maps": ["red_area,brown_area"]},
            {"return_marks": "wrinkle_mark"}, {"return_marks": ["unknown"]},
            {"return_side_results": "jawline_info"}, {"return_side_results": "other"},
            {"roi_outline_color": {"pores_color": "#00FF00"}},
            {"roi_outline_color": {"other": "00FF00"}}, {"roi_outline_color": "bad"},
        ]:
            self.assert_error("INVALID_OPTION", self.client.analyze_skin_pro, jpeg(), **opts)
        self.assert_error("INVALID_OPTION", self.client.create_face_rating_task, jpeg(), output_language="en")
        self.assert_error("INVALID_OPTION", self.client.create_skincare_advice_task,
                          ANALYSIS["data"], language="zh-cn")
        for opts in [{"aspect_ratio": "wide"}, {"aspect_ratio": "1:1\n"}, {"prompt": 1}]:
            self.assert_error("INVALID_OPTION", self.client.create_attractiveness_test_task, jpeg(), **opts)
        self.transport.assert_not_called()

    def test_read_only_pro_mapping_preserves_extensions(self):
        self.transport.return_value = reply(success())
        self.client.create_skincare_advice_task(MappingProxyType(ANALYSIS["data"]))
        body = self.transport.call_args.args[3]
        self.assertEqual(json.loads(body)["skin_analysis_data"], ANALYSIS["data"])

    def test_invalid_advice_never_submits(self):
        data = ANALYSIS["data"]
        for value in [ANALYSIS, "pro", {"task_id": "pro"}, dict(data, result=[]),
                      dict(data, product="skin_analysis_basic"), dict(data, status="failed"),
                      dict(data, result={"x": object()}), dict(data, task_id="")]:
            self.assert_error("INVALID_PRO_DATA", self.client.create_skincare_advice_task, value)
        self.transport.assert_not_called()

    def test_inclusive_image_limits(self):
        for method, size, product in [
            (self.client.analyze_skin_basic, 2, "skin_analysis_basic"),
            (self.client.analyze_skin_advanced, 5, "skin_analysis_advanced"),
            (self.client.analyze_skin_pro, 8, PRO),
            (self.client.create_face_rating_task, 10, "face_rating"),
            (self.client.create_attractiveness_test_task, 10, "attractiveness_test"),
        ]:
            task = success(product, "succeeded", result={}) if size < 10 else success(product)
            self.transport.return_value = reply(task)
            photo = jpeg()[:-2].ljust(size * MB - 2, b"\0") + jpeg()[-2:]
            self.assertEqual(method(photo), task)
            self.assertIn(photo, self.transport.call_args.args[3])
            self.transport.reset_mock()

    def test_image_validation(self):
        duplicate_frame = jpeg()[:15] + jpeg()[2:]
        invalid_scan = jpeg()[:19] + b"\x02" + jpeg()[20:]
        for photo in [None, b"", b"hello", jpeg(200), jpeg(height=4096), jpeg()[:-2],
                      jpeg() + b"extra", duplicate_frame, invalid_scan, jpeg()[:-3] + jpeg()[-2:],
                      b"\xff\xd8" + b"\xff" * 20, png(), bytes(8 * MB + 1)]:
            self.assert_error("INVALID_IMAGE", self.client.analyze_skin_pro, photo)
        for photo in [png(0), png(height=4096), png()[:24], jpeg(4096), b"RIFF",
                      webp(b"VP8X", bytes(4) + b"\xff\x0f" + bytes(4)),
                      webp(b"VP8L", bytes(5)), webp(b"VP8 ", bytes(10))]:
            self.assert_error("INVALID_IMAGE", self.client.create_face_rating_task, photo)
        self.assert_error("INVALID_IMAGE", self.client.analyze_skin_pro, jpeg(), left_side_image=jpeg(1))
        for method, size in [(self.client.analyze_skin_basic, 2), (self.client.analyze_skin_advanced, 5),
                             (self.client.analyze_skin_pro, 8), (self.client.create_face_rating_task, 10),
                             (self.client.create_attractiveness_test_task, 10)]:
            over_limit = jpeg()[:-2].ljust(size * MB - 1, b"\0") + jpeg()[-2:]
            self.assert_error("INVALID_IMAGE", method, over_limit)
        self.transport.assert_not_called()

    def test_key_and_origin_validation(self):
        for key in [None, "", " ", KEY + "\r\n"]:
            self.assert_error("MISSING_KEY", SkinCheckClient, key)
        for url in [None, "http://example.org", "https://", "https://a@b", "https://a:b@c",
                    "https://a?", "https://a#", "https://a/.", "https://a//",
                    "https://bad host", "https://.bad", "https://a..b", "https://-x",
                    "https://host:65536", "https://host:0", "https://[x]", "https://x\\y",
                    "https://x\n", "https://x#frag", "https://x/p", "https://x/?y",
                    "https://0x7f000001", "https://127.1", "https://a.123",
                    "https://x:bad", "https://x:/", "https://%2f", "https://" + KEY]:
            self.assert_error("INVALID_BASE_URL", SkinCheckClient, KEY, base_url=url)
        self.assertNotIn(KEY, repr(self.client))

    def test_task_id_as_one_segment_and_context_manager(self):
        task_id = "abc/789?x=#"
        self.transport.return_value = reply(success(task_id=task_id))
        with SkinCheckClient(KEY, base_url="https://example.org:8443/", timeout_ms=1234,
                             transport=self.transport) as client:
            client.get_task_status(task_id)
        method, url, headers, body, timeout = self.transport.call_args.args
        self.assertEqual((method, body, timeout), ("GET", None, 1234))
        self.assertEqual(url, "https://example.org:8443/api/developer/v1/tasks/abc%2F789%3Fx%3D%23")
        self.assertEqual(headers["skincheck-api-key"], KEY)
        self.assert_error("CLIENT_CLOSED", client.get_task_status, task_id)
        for invalid in ["", " ", ".", "..", "x\n", KEY, "prefix" + KEY, None, "\ud800"]:
            self.assert_error("INVALID_TASK_ID", self.client.get_task_result, invalid)
        self.transport.assert_called_once()

    @patch("urllib.request.HTTPSHandler.https_open")
    def test_default_urllib_never_follows_redirects(self, https_open):
        client = SkinCheckClient(KEY)
        for status in [301, 302, 303, 307, 308]:
            headers = Message()
            headers["Location"] = "https://other.example/path"
            response = addinfourl(io.BytesIO(b""), headers, BASE, status)
            response.msg = "Moved"
            https_open.return_value = response
            error = self.assert_error("HTTP_ERROR", client.analyze_skin_basic, jpeg())
            self.assertEqual(error.http_status, status)
            self.assertTrue(response.closed)
            https_open.assert_called_once()
            request = https_open.call_args.args[0]
            self.assertEqual(request.full_url, BASE + "skin-analysis-basic")
            self.assertEqual(request.unredirected_hdrs["Skincheck-api-key"], KEY)
            https_open.reset_mock()

    def test_network_http_timeout_never_retry_or_echo(self):
        for response, code in [(RuntimeError(KEY), "NETWORK_ERROR"),
                               (URLError(TimeoutError(KEY)), "TIMEOUT"),
                               (URLError(KEY), "NETWORK_ERROR"), (TimeoutError(KEY), "TIMEOUT"),
                               ((503, KEY.encode()), "HTTP_ERROR"), ((307, b""), "HTTP_ERROR")]:
            self.transport.side_effect = [response]
            error = self.assert_error(code, self.client.create_face_rating_task, jpeg())
            if code == "HTTP_ERROR":
                self.assertEqual(error.http_status, response[0])
            self.transport.assert_called_once()
            self.transport.reset_mock()

    def test_both_business_codes_are_required_for_success(self):
        for name, number, expected in [
            ("ERROR_PARAM", 401, "ERROR_PARAM"), ("ERROR_PARAM", 0, "ERROR_PARAM"),
            ("OK", 400, "BUSINESS_ERROR"), ("echo_" + KEY, 500, "BUSINESS_ERROR"),
            ("unsafe code", 1, "BUSINESS_ERROR"),
        ]:
            self.transport.return_value = reply(dict(success(), error_code=name, code=number, msg=KEY))
            error = self.assert_error(expected, self.client.get_task_status, "a")
            self.assertEqual((error.http_status, error.business_code), (200, number))

    def test_inconsistent_replies(self):
        for data in [None, {}, dict(success(), code=False), dict(success(), msg=None),
                     success(status="new"), success(product="unknown"), success(task_id=KEY),
                     success(task_id="other"), success(status="succeeded", result=[]), success()]:
            self.transport.return_value = reply(data)
            self.assert_error("INVALID_RESPONSE", self.client.get_task_result, "a")
        self.transport.return_value = (200, KEY.encode())
        self.assert_error("INVALID_RESPONSE", self.client.get_task_status, "a")
        self.transport.return_value = reply(ANALYSIS)
        self.assert_error("INVALID_RESPONSE", self.client.analyze_skin_basic, jpeg())
        self.transport.return_value = reply(success("face_rating", "processing"))
        self.assert_error("INVALID_RESPONSE", self.client.create_face_rating_task, jpeg())

    def test_rejects_failures_for_other_tasks_or_products(self):
        self.transport.return_value = reply(success(status="failed", error={"code": "queue_timeout"}))
        self.assert_error("INVALID_RESPONSE", self.client.wait_for_task, "another-task")
        self.assert_error("INVALID_RESPONSE", self.client.analyze_skin_pro, jpeg())
        self.assertEqual(self.transport.call_count, 2)

    def test_failed_task_stops_polling(self):
        for value, expected in [("queue_timeout", "queue_timeout"), (KEY, "TASK_FAILED"),
                                (None, "TASK_FAILED"), ("a b", "TASK_FAILED")]:
            self.transport.return_value = reply(success(status="failed", error={"code": value}))
            self.assert_error(expected, self.client.wait_for_task, "a")
            self.transport.assert_called_once()
            self.transport.reset_mock()

    @patch("skincheck.client.time")
    def test_polling_budget_spans_sleep_and_result(self, clock):
        clock.monotonic.return_value = 0
        clock.sleep.side_effect = lambda delay: setattr(clock.monotonic, "return_value", delay)
        completed = success(status="succeeded", result={"status": "partial", "extra": []})
        self.transport.side_effect = [
            reply(success(status="processing")), reply(success(status="succeeded")), reply(completed)
        ]
        self.assertEqual(self.client.wait_for_task("a", interval_ms=2000, timeout_ms=7000), completed)
        clock.sleep.assert_called_once_with(2)
        self.assertEqual([(c.args[1], c.args[4]) for c in self.transport.call_args_list], [
            (BASE + "tasks/a", 7000), (BASE + "tasks/a", 5000), (BASE + "tasks/a/result", 5000),
        ])

    def test_polling_configuration(self):
        for value in [1999, 5001, 2500.0, None]:
            self.assert_error("INVALID_INTERVAL", self.client.wait_for_task, "a", interval_ms=value)
        for value in [True, 0, -1, float("inf"), 2**31]:
            self.assert_error("INVALID_TIMEOUT", self.client.wait_for_task, "a", timeout_ms=value)
            self.assert_error("INVALID_TIMEOUT", SkinCheckClient, KEY, timeout_ms=value)
        self.assert_error("INVALID_OPTION", self.client.wait_for_task, "a", cancel_event=True)
        stop = Event()
        stop.set()
        self.assert_error("ABORTED", self.client.wait_for_task, "a", cancel_event=stop)
        self.transport.assert_not_called()

    def test_timeout_during_delay(self):
        self.transport.return_value = reply(success())
        self.assert_error("TIMEOUT", self.client.wait_for_task, "a", timeout_ms=30)
        self.transport.assert_called_once()

    def test_timeout_and_cancellation_during_result(self):
        for expected in ["TIMEOUT", "ABORTED"]:
            stop, release, finished = Event(), Event(), Event()

            def transport(method, url, *args):
                if url.endswith("/result"):
                    if expected == "ABORTED":
                        stop.set()
                    release.wait(2)
                    finished.set()
                return reply(success(status="succeeded", result={}))

            self.transport.side_effect = transport
            try:
                self.assert_error(expected, self.client.wait_for_task, "a",
                                  cancel_event=stop, timeout_ms=100)
                self.assertFalse(finished.is_set())
            finally:
                release.set()
            self.assertTrue(finished.wait(1))
            self.assertEqual(self.transport.call_count, 2)
            self.transport.reset_mock()
