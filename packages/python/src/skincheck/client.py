"""Synchronous SkinCheck Developer API client."""

import ipaddress
import json
import math
import re
import secrets
import time
from threading import Event, Thread
from types import TracebackType
from typing import Literal, Mapping, NoReturn, cast, get_args
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .errors import SkinCheckApiError
from .types import (
    Envelope, Language, MapName, MarkName, OutputLanguage, Product, ResultEnvelope,
    RoiOutlineColor, Transport,
)


def _invalid_option() -> NoReturn:
    raise SkinCheckApiError("INVALID_OPTION", "Check the options for this operation.")


def _invalid_image() -> NoReturn:
    raise SkinCheckApiError("INVALID_IMAGE", "Check the image format, size and dimensions.")


def _invalid_response() -> NoReturn:
    raise SkinCheckApiError("INVALID_RESPONSE", "Unexpected SkinCheck response.")


def _validate_timeout(ms: int) -> None:
    if type(ms) is not int or not 1 <= ms <= 2_147_483_647:
        raise SkinCheckApiError("INVALID_TIMEOUT", "Set a positive timeout in milliseconds.")


def _valid_host(host: str) -> bool:
    if host.startswith("[") or re.fullmatch(r"[0-9.]+", host):
        try:
            if host.startswith("["):
                ipaddress.IPv6Address(host[1:-1])
            else:
                ipaddress.IPv4Address(host)
            return True
        except ValueError:
            return False
    # Reject abbreviated and hexadecimal IPv4 forms accepted by some resolvers.
    if re.fullmatch(r"(?:0x[0-9a-fA-F]+|[0-9]+)", host.split(".")[-1], re.I):
        return False
    return len(host) <= 253 and all(
        re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
        for label in host.split(".")
    )


def _origin(url: str, key: str) -> str:
    # Check the raw input before a URL parser can normalize paths or controls.
    match = isinstance(url, str) and re.fullmatch(
        r"https://(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?/?", url, re.I | re.ASCII
    )
    if (not match or not _valid_host(match[1]) or not 1 <= int(match[2] or 443) <= 65535
            or key.lower() in url.lower()):
        raise SkinCheckApiError("INVALID_BASE_URL", "Use a trusted HTTPS origin.")
    return url.rstrip("/").lower()


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def _urllib_transport(
    method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout_ms: int
) -> tuple[int, bytes]:
    request = Request(url, data=body, method=method)
    for name, value in headers.items():
        request.add_unredirected_header(name, value)
    opener = build_opener(ProxyHandler({}), _NoRedirect())
    try:
        with opener.open(request, timeout=timeout_ms / 1000) as response:
            return response.status, response.read()
    except HTTPError as error:
        error.close()
        return error.code, b""


def _jpeg_dimensions(data: bytes) -> tuple[int, int]:
    # Walk segments rather than matching marker bytes inside EXIF thumbnails.
    if not data.endswith(b"\xff\xd9"):
        _invalid_image()
    cursor = 2
    frame = None
    while cursor + 3 < len(data) and data[cursor] == 0xFF:
        while cursor < len(data) and data[cursor] == 0xFF:
            cursor += 1
        if cursor + 3 > len(data):
            break
        marker = data[cursor]
        cursor += 1
        size = int.from_bytes(data[cursor:cursor + 2], "big")
        end = cursor + size
        if size < 2 or end > len(data):
            break
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            if frame is not None or size < 11 or size != 8 + 3 * data[cursor + 7]:
                break
            frame = (
                int.from_bytes(data[cursor + 5:cursor + 7], "big"),
                int.from_bytes(data[cursor + 3:cursor + 5], "big"),
            )
        if marker == 0xDA:
            if (frame and size >= 8 and size == 6 + 2 * data[cursor + 2]
                    and end < len(data) - 2):
                return frame
            break
        cursor = end
    _invalid_image()


def _webp_dimensions(data: bytes) -> tuple[int, int]:
    size = int.from_bytes(data[16:20], "little")
    if int.from_bytes(data[4:8], "little") + 8 != len(data) or 20 + size > len(data):
        _invalid_image()
    chunk = data[12:16]
    if chunk == b"VP8X" and size == 10:
        return (int.from_bytes(data[24:27], "little") + 1,
                int.from_bytes(data[27:30], "little") + 1)
    if chunk == b"VP8L" and size >= 5 and data[20] == 0x2F:
        bits = int.from_bytes(data[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if chunk == b"VP8 " and size >= 10 and data[23:26] == b"\x9d\x01\x2a":
        return (int.from_bytes(data[26:28], "little") & 0x3FFF,
                int.from_bytes(data[28:30], "little") & 0x3FFF)
    _invalid_image()


def _image_type(data: bytes, limit_mb: int) -> str:
    if not isinstance(data, bytes) or len(data) > limit_mb * 1024 * 1024:
        _invalid_image()
    portrait_task = limit_mb == 10
    if data.startswith(b"\xff\xd8"):
        mime = "image/jpeg"
        width, height = _jpeg_dimensions(data)
    elif (portrait_task and len(data) >= 33
          and data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")):
        mime = "image/png"
        width, height = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    elif portrait_task and len(data) >= 25 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        mime = "image/webp"
        width, height = _webp_dimensions(data)
    else:
        _invalid_image()
    if min(width, height) <= (0 if portrait_task else 200) or max(width, height) >= 4096:
        _invalid_image()
    return mime


def _multipart(
    images: dict[str, bytes], fields: dict[str, str], limit_mb: int
) -> tuple[bytes, str]:
    boundary = secrets.token_hex(24)
    parts = []
    for name, image in images.items():
        mime = _image_type(image, limit_mb)
        ext = "jpg" if mime == "image/jpeg" else mime.split("/")[1]
        parts.extend([
            (f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; '
             f'filename="{name}.{ext}"\r\nContent-Type: {mime}\r\n\r\n').encode(),
            image, b"\r\n",
        ])
    for name, value in fields.items():
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n'
            f'{value}\r\n'.encode()
        )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _remaining(deadline: float, cancel_event: Event | None) -> int:
    if cancel_event is not None and cancel_event.is_set():
        raise SkinCheckApiError("ABORTED", "The SkinCheck request was canceled.")
    ms = math.ceil((deadline - time.monotonic()) * 1000)
    if ms <= 0:
        raise SkinCheckApiError("TIMEOUT", "The SkinCheck request timed out.")
    return ms


def _send(
    transport: Transport, method: str, url: str, headers: Mapping[str, str],
    body: bytes | None, timeout_ms: int,
) -> tuple[int, bytes] | SkinCheckApiError:
    # Return a fresh error and raise it outside the handler so even __context__
    # cannot carry credentials from a transport exception.
    try:
        return transport(method, url, headers, body, timeout_ms)
    except (TimeoutError, URLError) as error:
        if isinstance(error, TimeoutError) or isinstance(error.reason, TimeoutError):
            return SkinCheckApiError("TIMEOUT", "The SkinCheck request timed out.")
    except Exception:
        pass
    return SkinCheckApiError("NETWORK_ERROR", "Unable to reach SkinCheck.")


def _poll_get(
    transport: Transport, url: str, headers: Mapping[str, str], timeout_ms: int,
    deadline: float, cancel_event: Event | None,
) -> tuple[int, bytes] | SkinCheckApiError:
    # urllib cannot interrupt a blocked read. Limit the worker to one GET so
    # cancellation can never leave a poll loop or a new submission running.
    replies: list[tuple[int, bytes] | SkinCheckApiError] = []

    def read() -> None:
        replies.append(_send(transport, "GET", url, headers, None, timeout_ms))

    worker = Thread(target=read, daemon=True)
    worker.start()
    while worker.is_alive():
        delay = _remaining(deadline, cancel_event) / 1000
        worker.join(min(delay, 0.05) if cancel_event is not None else delay)
    return replies[0]


class SkinCheckClient:
    """Server-side client. Supply a trusted origin and transport."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = "https://www.skincheck.pro",
        timeout_ms: int = 90_000,
        transport: Transport | None = None,
    ) -> None:
        if not isinstance(api_key, str) or not re.fullmatch(r"[!-~]+", api_key):
            raise SkinCheckApiError("MISSING_KEY", "Set a valid API key on the server.")
        _validate_timeout(timeout_ms)
        if transport is not None and not callable(transport):
            _invalid_option()
        self._base = _origin(base_url, api_key) + "/api/developer/v1/"
        self._key = api_key
        self._timeout_ms = timeout_ms
        self._transport = _urllib_transport if transport is None else transport

    def __enter__(self) -> "SkinCheckClient":
        return self

    def __exit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.close()

    def close(self) -> None:
        self._key = ""

    def _safe_code(self, code: object, fallback: str) -> str:
        if (isinstance(code, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", code)
                and self._key not in code):
            return code
        return fallback

    def _valid_id(self, task_id: object) -> bool:
        return (isinstance(task_id, str) and task_id.isprintable() and bool(task_id.strip())
                and task_id not in (".", "..") and (not self._key or self._key not in task_id))

    def _decode(
        self, status: int, raw: bytes, product: Product | None,
        task_id: str | None, completed: bool,
    ) -> Envelope | ResultEnvelope:
        if type(status) is not int or not 100 <= status <= 599 or not isinstance(raw, bytes):
            _invalid_response()
        if not 200 <= status < 300:
            raise SkinCheckApiError(
                "HTTP_ERROR", "SkinCheck returned an HTTP error.", http_status=status
            )
        try:
            envelope = json.loads(raw)
        except (ValueError, RecursionError):
            envelope = None
        if not isinstance(envelope, dict):
            _invalid_response()
        code, number = envelope.get("error_code"), envelope.get("code")
        if not isinstance(code, str) or type(number) is not int:
            _invalid_response()
        if code != "OK" or number != 0:
            raise SkinCheckApiError(
                "BUSINESS_ERROR" if code == "OK" else self._safe_code(code, "BUSINESS_ERROR"),
                "SkinCheck rejected the request.", http_status=status, business_code=number,
            )
        data = envelope.get("data")
        if not isinstance(data, dict):
            _invalid_response()
        if (not isinstance(envelope.get("msg"), str)
                or not self._valid_id(data.get("task_id"))
                or (task_id is not None and data["task_id"] != task_id)
                or data.get("product") not in get_args(Product)
                or (product is not None and data["product"] != product)):
            _invalid_response()
        state = data.get("status")
        if state == "failed":
            error = data.get("error")
            nested = error.get("code") if isinstance(error, dict) else None
            raise SkinCheckApiError(
                self._safe_code(nested, "TASK_FAILED"), "The SkinCheck task failed.",
                http_status=status,
            )
        if state not in ("queued", "processing", "succeeded"):
            _invalid_response()
        if completed:
            if state != "succeeded" or not isinstance(data.get("result"), dict):
                _invalid_response()
        elif product is not None and state != "queued":
            _invalid_response()
        return cast(Envelope | ResultEnvelope, envelope)

    def _request(
        self, path: str, *, payload: tuple[bytes, str] | None = None,
        product: Product | None = None, task_id: str | None = None,
        completed: bool = False, poll_deadline: float | None = None,
        cancel_event: Event | None = None,
    ) -> Envelope | ResultEnvelope:
        if not self._key:
            raise SkinCheckApiError("CLIENT_CLOSED", "The SkinCheck client is closed.")
        url = self._base + path
        if self._key in url:
            raise SkinCheckApiError("INVALID_TASK_ID", "Use a task ID returned by SkinCheck.")
        headers = {"skincheck-api-key": self._key, "Cache-Control": "no-store"}
        timeout = self._timeout_ms
        deadline = time.monotonic() + timeout / 1000
        if poll_deadline is not None:
            deadline = min(deadline, poll_deadline)
            timeout = min(timeout, _remaining(deadline, cancel_event))
            reply = _poll_get(self._transport, url, headers, timeout, deadline, cancel_event)
        elif payload is not None:
            body, headers["Content-Type"] = payload
            reply = _send(self._transport, "POST", url, headers, body, timeout)
        else:
            reply = _send(self._transport, "GET", url, headers, None, timeout)
        _remaining(deadline, cancel_event)
        if isinstance(reply, SkinCheckApiError):
            raise reply
        if not isinstance(reply, tuple) or len(reply) != 2:
            _invalid_response()
        response = self._decode(reply[0], reply[1], product, task_id, completed)
        _remaining(deadline, cancel_event)
        return response

    def analyze_skin_basic(self, image: bytes) -> ResultEnvelope:
        return cast(ResultEnvelope, self._request(
            "skin-analysis-basic", payload=_multipart({"image": image}, {}, 2),
            product="skin_analysis_basic", completed=True,
        ))

    def analyze_skin_advanced(
        self, image: bytes, *, face_quality_control: Literal[0, 1] | None = None,
        return_rect_confidence: Literal[0, 1] | None = None,
        return_maps: Literal["red_area"] | None = None,
    ) -> ResultEnvelope:
        fields = {}
        for name, flag in (("face_quality_control", face_quality_control),
                           ("return_rect_confidence", return_rect_confidence)):
            if flag is not None:
                if type(flag) is not int or flag not in (0, 1):
                    _invalid_option()
                fields[name] = str(flag)
        if return_maps is not None:
            if return_maps != "red_area":
                _invalid_option()
            fields["return_maps"] = return_maps
        return cast(ResultEnvelope, self._request(
            "skin-analysis-advanced", payload=_multipart({"image": image}, fields, 5),
            product="skin_analysis_advanced", completed=True,
        ))

    def analyze_skin_pro(
        self, image: bytes, *, left_side_image: bytes | None = None,
        right_side_image: bytes | None = None, return_maps: list[MapName] | None = None,
        return_marks: list[MarkName] | None = None,
        return_side_results: Literal["jawline_info"] | None = None,
        roi_outline_color: RoiOutlineColor | None = None,
    ) -> ResultEnvelope:
        images = {"image": image}
        if left_side_image is not None:
            images["left_side_image"] = left_side_image
        if right_side_image is not None:
            images["right_side_image"] = right_side_image
        fields = {}
        if return_side_results is not None:
            if return_side_results != "jawline_info" or len(images) < 2:
                _invalid_option()
            fields["return_side_results"] = return_side_results
        for name, values, options in (
            ("return_maps", return_maps, get_args(MapName)),
            ("return_marks", return_marks, get_args(MarkName)),
        ):
            if values is not None:
                if not isinstance(values, list) or not values or any(v not in options for v in values):
                    _invalid_option()
                fields[name] = ",".join(values)
        if roi_outline_color is not None:
            if not isinstance(roi_outline_color, dict) or any(
                key not in RoiOutlineColor.__annotations__ or not isinstance(color, str)
                or not re.fullmatch(r"[0-9a-fA-F]{6}", color)
                for key, color in roi_outline_color.items()
            ):
                _invalid_option()
            fields["roi_outline_color"] = json.dumps(roi_outline_color, separators=(",", ":"))
        return cast(ResultEnvelope, self._request(
            "skin-analysis-pro", payload=_multipart(images, fields, 8),
            product="skin_analysis_pro", completed=True,
        ))

    def create_skincare_advice_task(
        self, pro_data: Mapping[str, object], *, language: Language | None = None,
    ) -> Envelope:
        body = None
        if (isinstance(pro_data, Mapping) and self._valid_id(pro_data.get("task_id"))
                and pro_data.get("product") == "skin_analysis_pro"
                and pro_data.get("status") == "succeeded"
                and isinstance(pro_data.get("result"), dict)):
            payload: dict[str, object] = {"skin_analysis_data": dict(pro_data)}
            if language is not None:
                if language not in get_args(Language):
                    _invalid_option()
                payload["language"] = language
            try:
                body = json.dumps(payload, allow_nan=False).encode()
            except (TypeError, ValueError, RecursionError):
                pass
        if body is None:
            raise SkinCheckApiError(
                "INVALID_PRO_DATA", "Pass the complete data object from a successful Pro response."
            )
        return cast(Envelope, self._request(
            "skincare-advice/tasks", payload=(body, "application/json"),
            product="skincare_recommendations",
        ))

    def create_face_rating_task(
        self, image: bytes, *, output_language: OutputLanguage | None = None,
    ) -> Envelope:
        fields = {}
        if output_language is not None:
            if output_language not in get_args(OutputLanguage):
                _invalid_option()
            fields["output_language"] = output_language
        return cast(Envelope, self._request(
            "face-rating/tasks", payload=_multipart({"image": image}, fields, 10),
            product="face_rating",
        ))

    def create_attractiveness_test_task(
        self, image: bytes, *, aspect_ratio: str | None = None, prompt: str | None = None,
    ) -> Envelope:
        fields = {}
        if aspect_ratio is not None:
            if not isinstance(aspect_ratio, str) or not re.fullmatch(r"[0-9]+:[0-9]+", aspect_ratio):
                _invalid_option()
            fields["aspect_ratio"] = aspect_ratio
        if prompt is not None:
            if not isinstance(prompt, str) or re.search(r"[\ud800-\udfff]", prompt):
                _invalid_option()
            fields["prompt"] = prompt
        return cast(Envelope, self._request(
            "attractiveness-test/tasks", payload=_multipart({"image": image}, fields, 10),
            product="attractiveness_test",
        ))

    def _task_path(self, task_id: str) -> str:
        if not self._valid_id(task_id):
            raise SkinCheckApiError("INVALID_TASK_ID", "Use a task ID returned by SkinCheck.")
        return "tasks/" + quote(task_id, safe="")

    def get_task_status(self, task_id: str) -> Envelope:
        return cast(Envelope, self._request(self._task_path(task_id), task_id=task_id))

    def get_task_result(self, task_id: str) -> ResultEnvelope:
        return cast(ResultEnvelope, self._request(
            self._task_path(task_id) + "/result", task_id=task_id, completed=True,
        ))

    def wait_for_task(
        self, task_id: str, *, interval_ms: int = 2500, timeout_ms: int = 360_000,
        cancel_event: Event | None = None,
    ) -> ResultEnvelope:
        """Poll immediately, then every 2–5 seconds. Fetch the result once."""
        if type(interval_ms) is not int or not 2000 <= interval_ms <= 5000:
            raise SkinCheckApiError("INVALID_INTERVAL", "Poll at intervals of 2000 to 5000 ms.")
        _validate_timeout(timeout_ms)
        if cancel_event is not None and not isinstance(cancel_event, Event):
            _invalid_option()
        deadline = time.monotonic() + timeout_ms / 1000
        path = self._task_path(task_id)
        while True:
            response = self._request(
                path, task_id=task_id, poll_deadline=deadline, cancel_event=cancel_event,
            )
            if response["data"]["status"] == "succeeded":
                return cast(ResultEnvelope, self._request(
                    path + "/result", task_id=task_id, completed=True,
                    poll_deadline=deadline, cancel_event=cancel_event,
                ))
            delay = min(interval_ms, _remaining(deadline, cancel_event)) / 1000
            if cancel_event is None:
                time.sleep(delay)
            else:
                cancel_event.wait(delay)
