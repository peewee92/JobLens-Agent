"""Isolated Chromium end-to-end test; requires Playwright Chromium and fonttools."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlparse

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from playwright.sync_api import expect, sync_playwright


EXTENSION = Path(__file__).resolve().parents[1]
BOSS = "https://www.zhipin.com"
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
        if query == "双字体":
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
                '<main class="job-detail-section"><div class="job-sec-text">岗位职责：设计与维护可观测服务。'
                '任职要求：能使用 Python 构建检索应用并编写测试。</div></main>')
    else:
        body = "JobLens browser test fixture, not BOSS"
    route.fulfill(content_type="text/html; charset=utf-8", body=html(body))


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
        assert stored["report"]["version"] == "1.6.8"
        assert "v1.6.8-" in stored["jsonFilename"]

        detail = browser.new_page()
        detail.goto(BOSS + "/job_detail/sampleB1.html")
        detail.evaluate("document.fonts.ready")
        quick = popup.evaluate("""async expectedUrl => {
            const [tab] = await chrome.tabs.query({url: expectedUrl});
            return chrome.tabs.sendMessage(tab.id, {type:'CAPTURE_CURRENT_JOB',expectedUrl}, {frameId:0});
        }""", detail.url)
        assert quick["status"] == "preview" and quick["job"]["salary"] == "15-25K"
        assert quick["job"]["salaryFontMaps"] == [ROTATED]
        print("Chromium: 7 rows across modern/legacy lists, 2 verified fonts, 3 fail-closed rows, exports and quick preview passed.")
        browser.close()


if __name__ == "__main__":
    run()
