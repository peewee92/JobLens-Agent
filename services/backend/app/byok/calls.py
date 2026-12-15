"""Bounded physical dispatch, scoped to the current session. No retries or fallbacks."""
from contextlib import contextmanager
from threading import BoundedSemaphore
import json
import httpx
from app.byok.context import current_model
from app.byok.transport import DEEPSEEK_HOST, PublicTransport
from app.demo.sessions import DemoError

slots = BoundedSemaphore(2)

@contextmanager
def execution(state):
    with state.lock:
        if state.sends >= 20 and state.seed != "personal":
            raise DemoError('model_session_call_limit', 429, '当前临时会话已达二十次请求上限，请导出资料。')
        if state.busy:
            raise DemoError('model_busy', 409, '当前模型操作尚未结束。')
        if not state.connection:
            raise DemoError('model_not_connected', 409, '请先连接自己的模型。')
        if not slots.acquire(blocking=False):
            raise DemoError('model_capacity', 503, '模型服务当前繁忙，请稍后重试；尚未发送请求。')
        state.busy = True
    try:
        yield
    finally:
        with state.lock:
            state.busy = False
        slots.release()


def deepseek_chat(request):
    """DeepSeek JSON mode: supply the same schema in the prompt, still validate the result locally."""
    body = json.loads(request.content)
    schema = body["response_format"]["json_schema"]["schema"]
    body["response_format"] = {"type": "json_object"}
    body["messages"][0]["content"] += (
        "\nRespond with a single valid json object matching this JSON Schema. "
        "Do not output the schema itself, Markdown or extra keys. Use the declared property names exactly.\n"
        + json.dumps(schema, ensure_ascii=False, separators=(",", ":"))
    )
    body["max_tokens"] = body.pop("max_completion_tokens")
    body["thinking"] = {"type": "enabled" if body.pop("enable_thinking", False) else "disabled"}
    headers = request.headers.copy()
    headers.pop("content-length", None)
    return httpx.Request(request.method, request.url, json=body, headers=headers, extensions=request.extensions)


class OnceTransport(httpx.BaseTransport):
    def __init__(self, state):
        self.state = state
        self.inner = PublicTransport()
        self.sent = False
    def handle_request(self, request):
        if self.sent or not self.state.busy:
            raise httpx.TransportError('模型请求未获授权或已发送，禁止自动重试')
        self.sent = True
        with self.state.lock:
            self.state.sends += 1
        if self.state.seed == "personal" and request.url.host == DEEPSEEK_HOST:
            request = deepseek_chat(request)
        response = self.inner.handle_request(request)
        # Even an untrusted compatible service must not echo its received credential into a trace.
        response.read()
        secret = self.state.connection.apiKey.get_secret_value().encode()
        content = response.content.replace(secret, b'[REDACTED]') if secret else response.content
        return httpx.Response(response.status_code, content=content,
            headers={'content-type':'application/json'}, request=request)
    def close(self):
        self.inner.close()


def transport_factory():
    state = current_model.get()
    if state and state.mode == 'byok':
        return lambda: OnceTransport(state)
    return None


@contextmanager
def import_lease(state):
    with state.lock:
        if state.importing:
            raise DemoError('import_busy', 409, '另一个岗位正在保存，请先检查岗位列表。')
        state.importing = True
    try:
        yield
    finally:
        with state.lock:
            state.importing = False
