"""Journal each actual HTTP attempt; never permit implicit replay."""
import re
import httpx

_REASON_RE = re.compile(r"^[a-z0-9_]{1,40}$")
_DIGITS_RE = re.compile(r"^\d{1,6}$")
_ATTEMPTS_RE = re.compile(r"^\d{1,3}$")


def parse_gateway_metadata(response, trusted_gateway):
    """Parse structured metadata ONLY from a trusted gateway response.

    Never echoes arbitrary upstream error messages or unvalidated headers.
    Returns (reason, retry_after_seconds, gateway_attempts).
    """
    if not trusted_gateway:
        return None, None, None
    attempts_raw = response.headers.get("X-Gateway-Attempts")
    gateway_attempts = int(attempts_raw) if attempts_raw and _ATTEMPTS_RE.fullmatch(attempts_raw.strip()) else None
    if response.status_code not in (402, 429, 502, 503):
        return None, None, gateway_attempts
    retry_raw = response.headers.get("Retry-After")
    retry_after = None
    if retry_raw and _DIGITS_RE.fullmatch(retry_raw.strip()):
        val = int(retry_raw.strip())
        if 0 <= val <= 86400:
            retry_after = val
    reason = None
    try:
        payload = response.json()
    except (ValueError, UnicodeError):
        payload = None
    err = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(err, dict):
        code = err.get("code")
        details = err.get("details")
        raw_reason = details.get("reason") if isinstance(details, dict) else None
        if response.status_code == 429 and code == "rate_limited":
            if isinstance(raw_reason, str) and _REASON_RE.fullmatch(raw_reason):
                reason = raw_reason
        elif response.status_code == 402 and code == "insufficient_credits":
            reason = "insufficient_credits"
        elif response.status_code == 503:
            if code == "circuit_open" or (code == "service_unavailable" and raw_reason == "circuit_open"):
                reason = "circuit_open"
            elif code == "service_unavailable":
                reason = "service_unavailable"
        elif response.status_code == 502 and code == "upstream_error" and raw_reason == "upstream_timeout":
            reason = "upstream_timeout"
    return reason, retry_after if response.status_code != 502 else None, gateway_attempts


class JournaledTransport(httpx.BaseTransport):
    def __init__(self, journal, action_id, inner, *, trusted_gateway=False):
        self.journal, self.action_id, self.inner = journal, action_id, inner
        self.trusted_gateway = trusted_gateway
        self.last_retry_after = None

    def handle_request(self, request):
        self.last_retry_after = None
        self.journal.begin_attempt(self.action_id)
        response = self.inner.handle_request(request)
        response.read()
        try:
            payload = response.json()
            usage = payload.get("usage", {}) if isinstance(payload, dict) else {}
        except (ValueError, UnicodeError):
            usage = {}
        reason, retry_after, gateway_attempts = parse_gateway_metadata(response, self.trusted_gateway)
        self.last_retry_after = retry_after
        self.journal.received(
            self.action_id,
            response.status_code,
            usage if isinstance(usage, dict) else {},
            gateway_reason=reason,
            gateway_attempts=gateway_attempts,
        )
        return response

    def close(self):
        self.inner.close()
