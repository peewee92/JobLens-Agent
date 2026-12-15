"""Opt-in real browser journey, starting with the launcher's three synthetic reports."""
from contextlib import closing, contextmanager
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote, urlsplit

import pytest

ROOT = Path(__file__).resolve().parents[3]
COMMAND = (
    "cd services/backend && JOBLENS_TEST_PRODUCT_BROWSER=1 "
    "uv run --locked --no-env-file --extra browser pytest -q browser_tests/test_product_demo_browser.py"
)
pytestmark = pytest.mark.skipif(
    os.getenv("JOBLENS_TEST_PRODUCT_BROWSER") != "1",
    reason="opt in with JOBLENS_TEST_PRODUCT_BROWSER=1 and install Chromium",
)


def stage_demo(root):
    # Next dev writes generated types beside the source. Run it on a copy, never
    # on a developer's checkout. Allowlist source; don't copy dotenv or app data.
    def ignore(directory, names):
        return [
            name for name in names
            if name.startswith(".env") or name == "__pycache__" or (Path(directory) / name).is_symlink()
        ]

    for name in (
        "services/backend/app", "services/backend/alembic", "apps/web/app",
        "apps/web/components", "apps/web/lib", "packages/contracts",
    ):
        shutil.copytree(ROOT / name, root / name, ignore=ignore)
    for name in (
        "scripts/demo.py", "services/backend/alembic.ini", "services/backend/scripts/seed_product_demo.py",
        "apps/web/package.json", "apps/web/tsconfig.json", "apps/web/next-env.d.ts",
        "apps/web/next.config.ts", "apps/web/postcss.config.mjs", "apps/web/proxy.ts",
        "pnpm-workspace.yaml", "pnpm-lock.yaml",
    ):
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, target, follow_symlinks=False)
        assert not target.is_symlink(), f"Unexpected source symlink: {name}"
    (root / "services/backend/.venv").symlink_to(ROOT / "services/backend/.venv", target_is_directory=True)
    # Keep pnpm's relative package links inside Turbopack's workspace root.
    for name in ("node_modules", "apps/web/node_modules"):
        shutil.copytree(ROOT / name, root / name, symlinks=True)


def loopback_ports():
    with socket.socket() as backend, socket.socket() as web:
        backend.bind(("127.0.0.1", 0))
        web.bind(("127.0.0.1", 0))
        return backend.getsockname()[1], web.getsockname()[1]


@contextmanager
def running_demo(root, data, backend_port, web_port, log):
    env = {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL", "TMPDIR") if key in os.environ}
    home = root / ".home"
    home.mkdir(exist_ok=True)
    env.update(HOME=str(home), XDG_CONFIG_HOME=str(home / ".config"))
    command = [
        sys.executable, str(root / "scripts/demo.py"), "--directory", str(data),
        "--backend-port", str(backend_port), "--web-port", str(web_port),
    ]
    with log.open("w") as output:
        proc = subprocess.Popen(command, cwd=root, env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            origin = f"http://127.0.0.1:{web_port}"
            deadline = time.monotonic() + 195  # Launcher can wait up to 90s per service.
            while time.monotonic() < deadline and proc.poll() is None:
                if f"打开：{origin}\n" in log.read_text(errors="replace"):
                    break
                time.sleep(0.2)
            else:
                pytest.fail(f"环境错误：演示服务未就绪（退出码 {proc.poll()}），请查看启动日志。")
            yield origin
        finally:
            # The launcher handles SIGTERM and stops only its own backend/web process groups.
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=25)
            for port in (backend_port, web_port):
                with socket.socket() as check:
                    check.settimeout(1)
                    assert check.connect_ex(("127.0.0.1", port)) != 0, f"端口 {port} 在停止后仍可连接"


def test_three_job_browser_journey_persists_after_restart(tmp_path):
    artifacts = Path(os.getenv("JOBLENS_BROWSER_ARTIFACTS") or tmp_path / "failure")
    python_job = "Python 后端工程师"
    typescript_job = "TypeScript 工程师"
    senior_job = "高级后端工程师"
    workspace_label = f"打开岗位工作区：{python_job}"
    action = "核对并整理这个岗位的简历事实要点"
    stage = "环境：隔离源码与依赖"
    page = None
    with tempfile.TemporaryDirectory(dir=tmp_path, prefix="journey-") as directory:
        root = Path(directory)
        data = root / "synthetic-data"
        try:
            stage_demo(root)
            backend_port, web_port = loopback_ports()
            stage = "环境：启动 Chromium（需安装 browser extra 和 Chromium）"
            from playwright.sync_api import expect, sync_playwright

            def open_page(context, origin):
                context.route("**/*", lambda route: route.continue_()
                    if route.request.url.startswith(origin + "/") else route.abort())
                tab = context.new_page()
                tab.set_default_timeout(20_000)
                return tab

            def verify_analysis(tab):
                expect(tab.get_by_role("heading", name="本次目标岗位的差距与准备材料")).to_be_visible()
                expect(tab.get_by_text(f"准备目标：{python_job}", exact=True)).to_be_visible()

            def select_action_tab(tab):
                expect(tab.get_by_role("heading", name=python_job, exact=True)).to_be_visible()
                tab.get_by_role("tab", name="行动", exact=True).click()

            def verify_action(tab, status):
                if status == "已完成":
                    # Pending items take priority in the default list after completion.
                    tab.get_by_role("radio", name="已完成 1", exact=True).check()
                detail = tab.get_by_role("article").filter(has=tab.get_by_role("heading", name=action, exact=True))
                expect(detail.get_by_text(f"目的：整理岗位简历事实 · 状态：{status}", exact=True)).to_be_visible()
                return detail

            def profile_facts(db):
                return {
                    table: db.execute(f"SELECT * FROM {table} ORDER BY id").fetchall()
                    for table in ("user_profiles", "profile_evidence", "profile_skills", "evidence_proposals")
                }

            with sync_playwright() as playwright, closing(playwright.chromium.launch()) as browser:
                expect.set_options(timeout=15_000)
                try:
                    stage = "环境：首次启动演示"
                    with running_demo(root, data, backend_port, web_port, root / "first-launch.log") as origin:
                        context = browser.new_context(service_workers="block")
                        page = open_page(context, origin)
                        stage = "选择三个岗位并检查比较范围"
                        page.goto(origin)
                        page.get_by_role("link", name="选择岗位并检查分析输入").click()
                        page.get_by_role("button", name=re.compile("本页全选")).click()
                        page.get_by_role("button", name="检查所选岗位", exact=True).click()
                        expect(page.get_by_text("已选 3 个岗位，目前有 2 个可以比较。")).to_be_visible()
                        omitted = page.get_by_role("complementary", name="未进入排序的岗位及原因")
                        expect(omitted.get_by_role("listitem").filter(has_text=senior_job)).to_contain_text("明确的硬性条件冲突")

                        stage = "检查支持、证据不足和明确的年限冲突"
                        page.get_by_role("button", name="比较 2 个岗位", exact=True).click()
                        expect(page.get_by_role("heading", name="确认要准备的岗位")).to_be_visible()
                        expect(page.get_by_text("本轮已选 1 / 5 个准备岗位", exact=True)).to_be_visible()
                        first = page.get_by_role("region", name="排序第 1 项的依据")
                        expect(first.get_by_role("heading", name="已有支持")).to_be_visible()
                        expect(first.get_by_text("熟练掌握 Python", exact=False)).to_be_visible()
                        second = page.get_by_role("region", name="排序第 2 项的依据")
                        expect(second).to_contain_text("证据不足，当前不建议优先投入")
                        expect(second).to_contain_text("熟练掌握 TypeScript")
                        expect(second).to_contain_text("不能据此断言你不具备能力")
                        expect(page.get_by_role("checkbox")).to_have_count(2)
                        senior_link = page.get_by_role("complementary", name="未参与本次排序的岗位").get_by_role("link", name=senior_job)
                        detail = context.new_page()  # Reuses the same loopback-only request route.
                        page, comparison = detail, page
                        detail.goto(origin + senior_link.get_attribute("href"))
                        expect(detail.get_by_text("已确认总工作年限为 2 年，低于岗位要求的 5 年。", exact=False).first).to_be_visible()
                        detail.close()
                        page = comparison

                        stage = "只确认 Python、打开保存材料并开始行动"
                        expect(page.get_by_role("checkbox", name=re.compile(python_job))).to_be_checked()
                        expect(page.get_by_role("checkbox", name=re.compile(typescript_job))).not_to_be_checked()
                        page.get_by_role("button", name="确认这些目标并继续").click()
                        expect(page.get_by_role("heading", name="目标与准备材料已保存")).to_be_visible()
                        expect(page.get_by_text(f"已确认目标岗位：{python_job}", exact=True)).to_be_visible()
                        page.get_by_role("link", name="打开已保存的分析与准备材料").click()
                        verify_analysis(page)
                        expect(page.get_by_text("使用 Python 开发并维护合成服务，保留检查记录。", exact=False).first).to_be_visible()
                        analysis_url = page.url
                        page.get_by_role("button", name="创建准备工作区（1 个岗位）").click()
                        page.get_by_role("link", name=workspace_label).click()
                        page.get_by_role("tab", name="行动", exact=True).click()
                        workspace_path = urlsplit(page.url).path
                        page.get_by_role("button", name=f"开始行动：{action}", exact=True).click()
                        expect(page.get_by_role("button", name=f"标记完成：{action}", exact=True)).to_be_visible()

                        stage = "刷新工作区后进度不丢失"
                        page.reload()
                        select_action_tab(page)
                        verify_action(page, "进行中")
                        stage = "环境：停止首次启动的服务"
                    context.close()
                    page = None
                    stage = "环境：用同一个临时库重启"
                    with running_demo(root, data, backend_port, web_port, root / "restart.log") as origin:
                        stage = "全新浏览器会话从首页重新打开原分析和工作区"
                        context = browser.new_context(service_workers="block")
                        page = open_page(context, origin)
                        page.goto(origin)
                        page.get_by_role("link", name="打开本次保存的完整分析").click()
                        verify_analysis(page)
                        expect(page).to_have_url(analysis_url)
                        page.get_by_role("link", name=workspace_label).click()
                        select_action_tab(page)
                        verify_action(page, "进行中")
                        assert urlsplit(page.url).path == workspace_path
                        stage = "只读核对工作区、行动与零模型调用"
                        with closing(sqlite3.connect((data / "demo.db").as_uri() + "?mode=ro", uri=True)) as db:
                            workspaces = db.execute(
                                "SELECT id, current_analysis_thread_id FROM application_workspaces"
                            ).fetchall()
                            workspace_id = unquote(workspace_path.rsplit("/", 1)[-1])
                            thread_id = unquote(urlsplit(analysis_url).path.rsplit("/", 1)[-1])
                            assert workspaces == [(workspace_id, thread_id)]
                            assert db.execute(
                                "SELECT status FROM execution_action_items WHERE workspace_id=? AND description=?",
                                (workspace_id, action),
                            ).fetchall() == [("in_progress",)]
                            original_profile = profile_facts(db)

                        stage = "完成行动后刷新，职业事实不变，原分析仍可回看"
                        finish = page.get_by_role("button", name=f"标记完成：{action}", exact=True)
                        finish.click()
                        verify_action(page, "已完成")
                        page.reload()
                        select_action_tab(page)
                        completed = verify_action(page, "已完成")
                        expect(finish).to_have_count(0)
                        completed.get_by_role("link", name="查看行动创建时的分析与事实").click()
                        expect(page).to_have_url(analysis_url)
                        verify_analysis(page)
                        expect(page.get_by_text("使用 Python 开发并维护合成服务，保留检查记录。", exact=False).first).to_be_visible()
                        with closing(sqlite3.connect((data / "demo.db").as_uri() + "?mode=ro", uri=True)) as db:
                            assert profile_facts(db) == original_profile
                            assert db.execute(
                                "SELECT status FROM execution_action_items WHERE workspace_id=? AND description=?",
                                (workspace_id, action),
                            ).fetchall() == [("done",)]
                            for table in ("requirement_calls", "semantic_calls"):
                                assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,), table
                        stage = "环境：停止重启的服务"
                except Exception:
                    if page is not None:
                        artifacts.mkdir(parents=True, exist_ok=True)
                        try:
                            page.screenshot(path=artifacts / "failure.png", timeout=3_000)
                        except Exception as error:
                            print(f"未能保存截图：{error}")
                    raise
        except (Exception, pytest.fail.Exception):
            artifacts.mkdir(parents=True, exist_ok=True)
            (artifacts / "reproduce.txt").write_text(f"失败步骤：{stage}\n复现：{COMMAND}\n", encoding="utf-8")
            for log in (*root.glob("*.log"), *data.glob("*.log")):
                shutil.copy2(log, artifacts / log.name)
            print(f"失败步骤：{stage}\n复现：{COMMAND}\n诊断：{artifacts}")
            raise


def test_recommendation_queue_lists_more_than_three_and_reaches_the_next_batch(tmp_path):
    from playwright.sync_api import expect, sync_playwright

    stage_demo(tmp_path)
    backend_port, web_port = loopback_ports()
    data = tmp_path / "synthetic-data"
    with sync_playwright() as playwright, closing(playwright.chromium.launch()) as browser:
        expect.set_options(timeout=20_000)
        with running_demo(tmp_path, data, backend_port, web_port, tmp_path / "queue-launch.log") as origin:
            # Create synthetic fixtures through the local, offline demo API (no direct DB writes).
            api = playwright.request.new_context(base_url=f"http://127.0.0.1:{backend_port}/api/v1/")
            try:
                def post(path, **payload):
                    response = api.post(path, data=payload or None)
                    assert response.ok, f"{path}: HTTP {response.status}: {response.text()}"
                    return response.json()

                for index in range(51):
                    # A title outside the confirmed target role stays in the challenge group.
                    role = "平台运维工程师" if index == 0 else "Python 后端工程师"
                    job_id = post(
                        "job-imports/manual", title=f"合成投递队列 {role} {index + 1:02d}",
                        company="合成测试公司（非真实招聘）",
                        description=("任职要求：熟练掌握 Python，能够说明真实的服务开发与维护经验。\n"
                                     "加分项：熟悉 Docker，并能够说明容器部署经验。"),
                    )["jobId"]
                    extraction = post(f"jobs/{job_id}/requirement-extractions")
                    post(f"jobs/{job_id}/requirement-confirmations", actionId=f"queue-check-{index}",
                         extractionId=extraction["extractionId"], inputHash=extraction["inputHash"],
                         factsDigest=extraction["factsDigest"], confirmed=True)
                    post(f"jobs/{job_id}/match-report")
            finally:
                api.dispose()

            page = browser.new_page(service_workers="block")
            try:
                page.route("**/*", lambda route: route.continue_()
                           if route.request.url.startswith(origin + "/") else route.abort())
                page.goto(f"{origin}/jobs")
                page.get_by_role("link", name="按已有匹配结果排序", exact=True).click()
                expect(page.get_by_text("已有完整匹配 50 个 · 推荐候选 50 个", exact=True)).to_be_visible()
                first_batch = page.get_by_role("region", name="优先投入", exact=True).get_by_role("article")
                expect(first_batch).to_have_count(50)
                fourth = first_batch.filter(has_text="本批候选第 4 位")
                expect(fourth.get_by_role("link", name="查看为什么")).to_have_attribute(
                    "href", re.compile(r"/jobs/.+\?reportId=.+"),
                )
                expect(first_batch.last).to_contain_text("本批候选第 50 位")
                pager = page.get_by_role("navigation", name="投递清单分页")
                pager.get_by_role("link", name="下一页").click()
                expect(page).to_have_url(f"{origin}/recommendations?offset=50")
                expect(page.get_by_text("已有完整匹配 4 个 · 推荐候选 2 个", exact=True)).to_be_visible()
                challenge = page.get_by_role("region", name="挑战／待核实", exact=True)
                expect(challenge.get_by_role("article")).to_contain_text("本批候选第 2 位")
                for title in ("TypeScript 工程师", "高级后端工程师"):
                    card = page.get_by_role("article").filter(has=page.get_by_role("heading", name=title, exact=True))
                    expect(card).to_be_visible()
                    expect(card).not_to_contain_text("本批候选第")
                pager.get_by_role("link", name="上一页").click()
                expect(first_batch).to_have_count(50)
                page.goto(f"{origin}/recommendations?offset=100")
                expect(page.get_by_role("status").filter(has_text="已显示最后一个可用批次")).to_be_visible()
                expect(page.get_by_text("已有完整匹配 4 个 · 推荐候选 2 个", exact=True)).to_be_visible()
                with closing(sqlite3.connect((data / "demo.db").as_uri() + "?mode=ro", uri=True)) as db:
                    for table in ("requirement_calls", "semantic_calls"):
                        assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,), table
            finally:
                page.close()
