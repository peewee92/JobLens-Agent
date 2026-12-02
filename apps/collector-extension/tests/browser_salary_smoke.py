"""Isolated Chromium end-to-end test; requires Playwright Chromium and fonttools."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlparse

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from playwright.sync_api import expect, sync_playwright


EXTENSION = Path(__file__).resolve().parents[1]
BOSS = "https://www.zhipin.com"
VERSION = json.loads((EXTENSION / "manifest.json").read_text())["version"]
STANDARD = "0123456789"
ROTATED = "1250436879"
INVALID = "0220456779"


def font(order):
    """Generate test fonts whose digits are seven-segment rectangles."""
    segments = [(100, 650, 440, 710), (450, 390, 510, 640), (450, 100, 510, 350),
                (100, 30, 440, 90), (30, 100, 90, 350), (30, 390, 90, 640), (100, 355, 440, 385)]
    names = [".notdef", *("digit" + digit for digit in STANDARD)]
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({
        **{ord(digit): "digit" + digit for digit in STANDARD},
        **{0xE031 + i: "digit" + digit for i, digit in enumerate(order)},
    })
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    for idx, mask in enumerate(("012345", "12", "01643", "01623", "5612", "05623", "056423", "012", "0123456", "015623")):
        pen = TTGlyphPen(None)
        for seg in mask:
            x0, y0, x1, y1 = segments[int(seg)]
            pen.moveTo((x0, y0))
            pen.lineTo((x0, y1))
            pen.lineTo((x1, y1))
            pen.lineTo((x1, y0))
            pen.closePath()
        glyphs["digit" + str(idx)] = pen.glyph()
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({name: (560, 0) for name in names})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupNameTable({"familyName": "Salary Fixture", "styleName": "Regular"})
    builder.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    builder.setupPost()
    bytes_ = BytesIO()
    builder.save(bytes_)
    return b64encode(bytes_.getvalue()).decode()


def encode(salary, order):
    return "".join(chr(0xE031 + order.index(c)) if c in STANDARD else c for c in salary)


def html(content):
    faces = "".join(
        f"@font-face {{font-family:{name};src:url(data:font/ttf;base64,{font(order)}) format('truetype');}}"
        for name, order in (("SalaryA", STANDARD), ("SalaryB", ROTATED), ("SalaryBad", INVALID))
    )
    return f"<!doctype html><meta charset=utf-8><style>{faces}</style>{content}"


def card(identity, title, salary, font_family, layout):
    anchor = f'<a class="job-name" href="/job_detail/{identity}.html">{title}</a>'
    pay = f'<span style="font-family:{font_family}" class="job-salary">{salary}</span>'
    if layout == "legacy":
        return f'<article class="job-card-wrapper">{anchor}{pay}<span class="company-name">示例公司</span></article>'
    return (f'<div class="job-card-wrap"><li class="job-card-box"><div class="job-info">'
            f'<div class="job-title">{anchor}{pay}</div><span class="company-name">示例公司</span></div></li></div>')


def fixture(route):
    url = urlparse(route.request.url)
    if url.path == "/web/geek/jobs":
        query = parse_qs(url.query)["query"][0]
        if query == "办公样本 远程":
            cards = "".join(card(identity, title, "20-30K", "sans-serif", "legacy").replace(
                "</article>", '<span class="job-area">合肥·蜀山区</span></article>'
            ) for identity, title in (
                ("remotework1", "全栈开发工程师（可远程办公）"),
                ("remoteinterview1", "前端开发工程师（远程面试）"),
                ("remoteonsite1", "Java 全栈开发（须到岗，混合办公）"),
            ))
            body = f'<input value="{query}"><main class="job-list-box">{cards}</main>'
        elif query == "双字体":
            content = "".join(card(identity, title, salary, face, "modern") for identity, title, salary, face in (
                ("sampleA1", "标准编码", encode("11-20K", STANDARD), "SalaryA"),
                ("sampleB1", "轮换编码", encode("15-25K", ROTATED), "SalaryB"),
                ("sampleBad", "非双射", encode("15-25K", STANDARD), "SalaryBad"),
                ("sampleCon", "冲突（18-25K）", encode("15-25K", ROTATED), "SalaryB"),
            ))
            body = (f'<input value="{query}"><main class="page-jobs-main"><div class="job-recommend-result">'
                    f'<div class="job-list-container"><ul class="rec-job-list"><div class="card-area">'
                    f'{content}</div></ul></div></div></main>')
        else:
            content = "".join(card(identity, title, salary, face, "legacy") for identity, title, salary, face in (
                ("sampleA2", "旧版标准编码", encode("15-30K·14薪", STANDARD), "SalaryA"),
                ("sampleB2", "明文证据（7-20k）", encode("7-20K", ROTATED), "SalaryBad"),
                ("sampleUnk", "未知编码", "20-\uE8000K", "SalaryA"),
            ))
            body = f'<input value="{query}"><main class="job-list-box">{content}</main>'
    elif url.path == "/job_detail/sampleB1.html":
        salary = encode("15-25K", ROTATED)
        body = (f'<header class="job-banner"><h1>轮换编码</h1><span class="company-name">示例公司</span>'
                f'<span class="salary" style="font-family:SalaryB">{salary}</span></header>'
                '<main class="job-detail-section"><div class="job-sec-text">岗位职责：设计与维护可观测服务，'
                '负责检索服务的接口开发，设计数据清洗与索引更新流程，推动日志和指标规范落地，'
                '协同测试团队分析接口错误与响应时间，编写部署说明并维护上线检查表。'
                '负责建立数据质量检查规则、定期检查线上日志并复核问题修复的结果。'
                '任职要求：能使用 Python 构建检索应用并编写测试，熟悉关系型数据库和接口设计，'
                '能清晰记录关键技术决策，具备排查线上故障与改善服务稳定性的经验。'
                '能说明如何设置回归测试并使用性能数据评估方案。'
                '加分项：了解全文索引，能编写服务监控和告警脚本，并掌握容器化部署的基本操作。</div></main>')
    else:
        body = "JobLens browser test fixture, not BOSS"
    route.fulfill(content_type="text/html; charset=utf-8", body=html(body))


def verify_popup_layout(popup):
    popup.set_viewport_size({"width": 560, "height": 600})
    expect(popup.get_by_role("tab", name="找岗位")).to_have_attribute("aria-selected", "true")
    expect(popup.locator("#taskEstimate")).to_contain_text("最多 9 个搜索页 + 8 个详情页")
    assert len(popup.locator("#keywords").input_value().splitlines()) == 9
    assert popup.evaluate("""() => {
        const panel = document.querySelector('.popup');
        const box = panel.getBoundingClientRect();
        const style = getComputedStyle(panel);
        return box.left >= 4 && innerWidth - box.right >= 4
            && ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius',
                'borderBottomRightRadius'].every(corner => parseFloat(style[corner]) >= 16)
            && style.backgroundColor !== getComputedStyle(document.documentElement).backgroundColor;
    }""")
    assert popup.evaluate("""() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return rect('.keyword-editor').top - rect('.preset-row').bottom === 12
            && rect('#keywords').top - rect('#keywordPreset').bottom >= 12;
    }""")
    for size in ((560, 600), (560, 480)):
        popup.set_viewport_size(dict(zip(("width", "height"), size)))
        assert popup.evaluate("""() => {
            const {clientHeight, scrollHeight, clientWidth, scrollWidth} = document.documentElement;
            return scrollHeight === clientHeight && scrollWidth === clientWidth && !scrollY
                && ['#keywordPreset', '#keywords', '#selectedCities', '#remote',
                    '#taskEstimate', '#start'].every(id => {
                    const {top, bottom} = document.querySelector(id).getBoundingClientRect();
                    return top >= 0 && bottom <= innerHeight;
                });
        }"""), size
        assert popup.locator("#keywords").evaluate("(node) => node.scrollHeight <= node.clientHeight + 1"), size

    # Narrow/short window: only the content area scrolls; it never overlaps the action area.
    popup.set_viewport_size({"width": 380, "height": 360})
    assert popup.locator(".search-body").evaluate("(node) => node.scrollHeight > node.clientHeight")
    popup.locator("#openCityPicker").scroll_into_view_if_needed()
    assert popup.evaluate("""() => {
        const body = document.querySelector('.search-body');
        const start = document.querySelector('#start').getBoundingClientRect();
        return body.scrollTop > 0 && body.getBoundingClientRect().bottom < start.top
            && start.bottom <= innerHeight && !scrollY;
    }""")
    popup.set_viewport_size({"width": 560, "height": 600})

    before = popup.locator("#keywords").input_value()
    popup.locator("#keywordPreset").select_option("aiProductDelivery")
    expect(popup.locator("#keywords")).to_have_value(before)
    popup.locator("#keywords").fill("未提交草稿")
    popup.locator("#openSettings").click()
    expect(popup.get_by_role("tab", name="筛选设置")).to_be_focused()
    popup.locator("#minSalaryK").fill("16")
    popup.get_by_role("tab", name="筛选设置").press("ArrowRight")
    expect(popup.locator("#quickCapture")).to_be_visible()
    popup.get_by_role("tab", name="快存").press("End")
    expect(popup.locator("#resultSummary")).to_contain_text("还没有可查看的搜索结果")
    popup.locator("#downloadJson").click()
    expect(popup.locator("#resultStatus")).to_contain_text("还没有完整报告")
    popup.get_by_role("tab", name="上次结果").press("Home")
    expect(popup.locator("#filterSummary")).to_contain_text("16K")
    expect(popup.locator("#keywordPreset")).to_have_value("aiProductDelivery")
    expect(popup.locator("#keywords")).to_have_value("未提交草稿")
    popup.locator("#openCityPicker").press("Enter")
    expect(popup.locator("#citySearch")).to_be_focused()
    expect(popup.locator("#start")).to_be_hidden()
    popup.locator("#citySearch").fill("上海")
    city = popup.locator("#cityList").get_by_role("button", name="上海")
    city.press("Space")
    expect(city).to_be_focused()
    expect(city).to_have_attribute("aria-pressed", "true")
    city.press("Escape")
    expect(popup.locator("#openCityPicker")).to_be_focused()
    expect(popup.locator("#selectedCities")).to_contain_text("上海")
    expect(popup.locator("#keywords")).to_have_value("未提交草稿")
    assert not popup.evaluate("async () => (await chrome.storage.local.get('lastConfig')).lastConfig")
    print("Chromium: 12 px gap, all 9 keywords and search controls in the first screen, compact layout, keyboard and drafts passed.")


def run():
    ext_id = sha256(str(EXTENSION).encode()).hexdigest()[:32].translate(
        str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
    base = "chrome-extension://" + ext_id
    with TemporaryDirectory(prefix="joblens-salary-browser-") as profile, sync_playwright() as playwright:
        browser = playwright.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, accept_downloads=True,
            args=[f"--disable-extensions-except={EXTENSION}", f"--load-extension={EXTENSION}"],
        )
        browser.route(BOSS + "/**", fixture)
        popup = browser.pages[0]
        popup.goto(base + "/popup.html")
        verify_popup_layout(popup)
        popup.evaluate("""async () => chrome.storage.local.set({pendingConfig: {
            version: chrome.runtime.getManifest().version, selectedCities:[{code:'101200100',name:'武汉'}],
            keywords:['双字体','旧列表'], pagesPerQuery:1, minSalaryK:14, minRelevanceScore:0,
            scopes:{remote:false}, detailMode:'off', delayMinMs:0, delayMaxMs:0
        }})""")
        runner = browser.new_page()
        runner.goto(base + "/runner.html")
        try:
            expect(runner).to_have_title(re.compile(r"^(部分)?完成"), timeout=45000)
        except AssertionError as exc:
            raise AssertionError(runner.locator("#log").inner_text()) from exc
        stored = runner.evaluate("async () => (await chrome.storage.local.get('lastRun')).lastRun")
        rows = {row["title"]: row for row in stored["report"]["candidates"]}
        expected = {
            "标准编码": ("11-20K", 11, False, False),
            "轮换编码": ("15-25K", 15, True, False),
            "非双射": ("", None, False, True),
            "冲突（18-25K）": ("", None, False, True),
            "旧版标准编码": ("15-30K·14薪", 15, True, False),
            "明文证据（7-20k）": ("7-20k", 7, False, False),
            "未知编码": ("", None, False, True),
        }
        assert {title: (row["salary"], row["salaryMinK"], row["keep"], row["salaryDecodeFailed"])
                for title, row in rows.items()} == expected
        diagnostics = stored["diagnostics"]
        assert diagnostics["digitMapBijectionOk"]
        assert diagnostics["salaryVerifiedFontMapCount"] == 2
        assert diagnostics["salaryDecodeFailedCount"] == 3
        assert diagnostics["salaryDecodeMismatchSamples"][0]["actual"] == "15-25K"
        assert "learnedDigitMap" not in diagnostics
        assert len(stored["report"]["jobs"]) == 2
        assert stored["report"]["version"] == VERSION
        assert f"v{VERSION}-" in stored["jsonFilename"]

        detail = browser.new_page()
        detail.goto(BOSS + "/job_detail/sampleB1.html")
        detail.evaluate("document.fonts.ready")
        quick = popup.evaluate("""async expectedUrl => {
            const [tab] = await chrome.tabs.query({url: expectedUrl});
            return chrome.tabs.sendMessage(tab.id, {type:'CAPTURE_CURRENT_JOB',expectedUrl}, {frameId:0});
        }""", detail.url)
        assert quick["status"] == "preview" and quick["job"]["salary"] == "15-25K"
        assert quick["job"]["salaryFontMaps"] == [ROTATED]
        popup.get_by_role("tab", name="快存").click()
        detail.bring_to_front()
        popup.locator("#quickCapture").evaluate("(button) => button.click()")
        expect(popup.locator("#quickJobTitle")).to_have_text("轮换编码")
        expect(popup.locator("#quickDescription")).to_have_value(re.compile("岗位职责.*维护", re.S))
        expect(popup.locator("#quickDescription")).to_have_attribute("readonly", "")
        expect(popup.locator("#quickSync")).to_be_enabled()
        expect(popup.locator("#quickStatus")).to_contain_text("尚未同步")
        assert not popup.evaluate("async () => (await chrome.storage.local.get('quickSaveReceipt')).quickSaveReceipt")
        popup.reload()
        popup.get_by_role("tab", name="快存").click()
        expect(popup.locator("#quickStatus")).to_contain_text("已恢复上次草稿")
        popup.evaluate("""() => { window.fetch = async (url, options) => {
            if (url !== 'http://127.0.0.1:8102/api/v1/job-imports' || options.method !== 'POST') throw new Error('Unexpected request');
            const {jobs, version} = JSON.parse(options.body);
            if (jobs.length !== 1 || jobs[0].title !== '轮换编码' || version !== chrome.runtime.getManifest().version) {
                throw new Error('Unexpected report');
            }
            return Response.json({importId:'imp_offline_quick', received:1, created:1, updated:0, skipped:0, errors:[]});
        }; }""")
        detail.bring_to_front()
        popup.locator("#quickSync").evaluate("(button) => button.click()")
        expect(popup.locator("#quickStatus")).to_contain_text("新增 1")
        expect(popup.locator("#quickOpenImport")).to_be_visible()
        print("Chromium: 7 rows, 2 verified fonts, 3 fail-closed rows, exports and restored quick-save draft passed.")

        popup.reload()
        popup.get_by_role("tab", name="上次结果").click()
        expect(popup.locator("#resultSummary")).to_contain_text("最终 2")
        with popup.expect_download() as report_download:
            popup.locator("#downloadJson").click()
        assert json.loads(Path(report_download.value.path()).read_text())["version"] == VERSION
        popup.get_by_role("tab", name="找岗位").click()
        expect(popup.locator("#taskEstimate")).to_contain_text("最多 9 个搜索页 + 8 个详情页")
        expect(popup.locator("#remote")).not_to_be_checked()
        popup.locator("#keywords").fill("\n".join(f"测试词{i}" for i in range(33)))
        popup.locator("#start").click()
        expect(popup.locator("#status")).to_contain_text("单轮最多搜索 32 页")
        assert not popup.evaluate("async () => (await chrome.storage.local.get('pendingConfig')).pendingConfig")
        popup.locator("#keywordPreset").select_option("aiProductDelivery")
        popup.locator("#useKeywordTemplate").click()
        expect(popup.locator("#keywords")).to_have_value(re.compile("AI 产品经理.*FDE", re.S))
        popup.locator("#keywordPreset").select_option("general")
        popup.locator("#useKeywordTemplate").click()
        expect(popup.locator("#keywords")).to_have_value(re.compile("Java 全栈开发.*Python 全栈开发.*产品经理", re.S))
        expect(popup.locator("#keywords")).not_to_have_value(re.compile("AI 应用开发|FDE"))
        assert not popup.evaluate("async () => (await chrome.storage.local.get('pendingConfig')).pendingConfig")
        popup.locator("#keywords").fill("办公样本")
        popup.locator("#remote").check()
        popup.locator("#selectedCities .chip-remove").click()
        popup.get_by_role("tab", name="筛选设置").click()
        popup.locator(".advanced-settings summary").click()
        popup.locator("#minRelevanceScore").fill("0")
        popup.locator("#detailMode").select_option("off")
        popup.get_by_role("tab", name="找岗位").click()
        with browser.expect_page() as new_runner:
            popup.locator("#start").click()
        remote_run = new_runner.value
        expect(remote_run).to_have_title(re.compile(r"^(部分)?完成"), timeout=45000)
        report = remote_run.evaluate("async () => (await chrome.storage.local.get('lastRun')).lastRun.report")
        decisions = {j["title"]: (j["remoteStatus"], j["keep"]) for j in report["candidates"]}
        assert decisions == {
            "全栈开发工程师（可远程办公）": ("confirmed", True),
            "前端开发工程师（远程面试）": ("unknown", False),
            "Java 全栈开发（须到岗，混合办公）": ("rejected", False),
        }, decisions
        assert report["jobs"][0]["area"] == "合肥·蜀山区"
        print("Chromium: default budget, oversized rejection, and real popup-to-runner remote evidence flow passed with offline pages.")
        browser.close()


if __name__ == "__main__":
    run()
