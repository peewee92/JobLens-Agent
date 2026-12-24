"""Account/local-browser scoped model connections. No imported demo sessions or durable keys."""
import asyncio
import os
import re
import secrets
import time
from contextlib import nullcontext
from dataclasses import dataclass
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, File, UploadFile
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from app.api.deps import get_resume_document_parser
from app.api.v1.profile_proposals import read_resume_file
from app.byok import api
from app.byok.calls import execution
from app.byok.context import ModelSession, current_model
from app.core.config import get_settings
from app.demo.sessions import DemoError

router = APIRouter(prefix="/api/v1/ai")
router.add_api_route("/connection", api.get_connection, methods=["GET"])
router.add_api_route("/connection", api.put_connection, methods=["PUT"])
router.add_api_route("/connection", api.delete_connection, methods=["DELETE"])
router.add_api_route("/profile-calls", api.profile_call, methods=["POST"])
router.add_api_route("/profile-calls/{action_id}", api.call_status, methods=["GET"])


@router.post("/resume-text")
async def preview(file: UploadFile = File(), parser=Depends(get_resume_document_parser)):
    text = parser.parse(await read_resume_file(file)).text
    return {"resumeText": text}


@router.post("/profile-plan")
def profile_plan(value: api.ProfilePlanInput):
    state = api.state()
    with state.lock:
        plan = api.plan_for(state, "profile", value.resumeText)
        return {**plan, "destination": urlsplit(state.connection.baseUrl).hostname}


@dataclass
class _Entry:
    state: ModelSession
    deadline: float
    last: float
    timer: asyncio.TimerHandle | None = None


class ConnectionBoundary:
    """One memory-only connection per signed-in session or local HTTP-only browser cookie."""
    def __init__(self, app, *, cloud=False):
        self.app = app
        self.cloud = cloud
        self.entries: dict[tuple[str, str], _Entry] = {}

    def uses_local_requirement_gateway(self):
        if self.cloud or os.getenv("JOBLENS_LOCAL_PRODUCT") != "1" or os.getenv("JOBLENS_LOCAL_REQUIREMENT_GATEWAY") != "1":
            return False
        settings = get_settings()
        return (settings.app_env == "local" and settings.requirement_extractor_provider == "openai"
                and settings.requirement_extractor_api_style == "chat_completions"
                and re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}/v1/?", settings.openai_base_url) is not None)

    def expire(self, key, entry):
        if self.entries.get(key) is not entry:
            return
        wait = min(entry.deadline, entry.last + 1800) - time.monotonic()
        if wait > 0 or entry.state.busy:
            entry.timer = asyncio.get_running_loop().call_later(max(1, wait), self.expire, key, entry)
            return
        self.entries.pop(key)
        entry.state.connection = None
        entry.state.plans.clear()
        entry.state.calls.clear()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path, method = scope["path"], scope["method"]
        job = re.fullmatch(r"/api/v1/jobs/[^/]+/(requirement|semantic)-(calls|call-plan)(?:/[^/]+)?", path)
        if not (job or path.startswith("/api/v1/ai/")):
            return await self.app(scope, receive, send)
        headers = Headers(scope=scope)
        token = headers.get("x-joblens-connection", "")
        owner = headers.get("x-joblens-owner", "") if self.cloud else "local"
        key = owner, token
        now = time.monotonic()
        entry = self.entries.get(key)
        if entry and min(entry.deadline, entry.last + 1800) <= now:
            self.expire(key, entry)
            entry = None
        try:
            if path == "/api/v1/ai/connection" and method == "PUT" and not entry:
                if not re.fullmatch(r"[0-9a-f]{64}", token) or not owner:
                    raise DemoError("missing_session", 401, "请从自己的账号或本地页面连接。")
                if len(self.entries) >= 128 or key in self.entries:
                    raise DemoError("model_capacity", 503, "当前连接繁忙，请稍后再试。")
                entry = _Entry(ModelSession(mode="byok", seed="personal", version=secrets.randbits(48)), now + 7200, now)
                self.entries[key] = entry
                self.expire(key, entry)
            if entry:
                entry.last = now
            if job and job.group(1) == "requirement" and not (entry and entry.state.connection) and self.uses_local_requirement_gateway():
                # Operator-configured loopback only. The requirement endpoint still verifies the
                # plan digest, explicit consent and one-call budget before dispatching.
                return await self.app(scope, receive, send)
            state = entry.state if entry else ModelSession(mode="byok", seed="personal")
            mark = current_model.set(state)
            try:
                with execution(state) if job and method == "POST" else nullcontext():
                    await self.app(scope, receive, send)
            finally:
                current_model.reset(mark)
                if entry and path.endswith("/connection") and not state.connection and not state.busy:
                    if entry.timer:
                        entry.timer.cancel()
                    entry.deadline = 0
                    self.expire(key, entry)
        except DemoError as exc:
            await JSONResponse({"error": {"code": exc.code, "message": exc.message}},
                               status_code=exc.status)(scope, receive, send)


def install_product(app, *, cloud=False):
    from app.api.v1.ai_preparation import router as preparation
    app.include_router(router)
    app.include_router(preparation, prefix="/api/v1/ai")
    app.add_middleware(ConnectionBoundary, cloud=cloud)

    @app.exception_handler(DemoError)
    async def model_error(_request, exc):
        return JSONResponse({"error": {"code": exc.code, "message": exc.message}}, status_code=exc.status)
