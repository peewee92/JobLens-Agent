import assert from "node:assert/strict";
import test from "node:test";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {ModelSessionStart} from "../components/model-connection";

function render(overrides: Partial<Parameters<typeof ModelSessionStart>[0]> = {}) {
  return renderToStaticMarkup(createElement(ModelSessionStart, {
    seed: "blank", busy: false, error: "", onSeedChange() {}, onSubmit() {}, onCheck() {}, ...overrides,
  }));
}

test("session seeds are visible radio choices with labels and separate descriptions", () => {
  const html = render({seed: "sample"});
  assert.doesNotMatch(html, /<select\b/);
  assert.match(html, /<legend>初始资料<\/legend>/);
  const radios = html.match(/<input[^>]+type="radio"[^>]+>/g) ?? [];
  assert.equal(radios.length, 2);
  for (const [index, seed] of ["blank", "sample"].entries()) {
    assert.match(radios[index], /name="seed"/);
    assert.match(radios[index], new RegExp(`value="${seed}"`));
    assert.match(radios[index], new RegExp(`aria-labelledby="model-seed-${seed}-title"`));
    assert.match(radios[index], new RegExp(`aria-describedby="model-seed-${seed}-hint"`));
  }
  assert.doesNotMatch(radios[0], /\bchecked/);
  assert.match(radios[1], /\bchecked/);
  assert.match(html, /aria-describedby="model-session-reset-note">确认并创建会话/);
  assert.match(html, /创建会话本身不会调用模型/);
});

test("creation shows immediate pending feedback and disables both choices and submit", () => {
  const html = render({busy: true});
  assert.match(html, /<fieldset[^>]+disabled/);
  assert.match(html, /<button(?=[^>]+\bdisabled)(?=[^>]+type="submit")[^>]+>正在创建会话/);
  assert.match(html, /role="status"/);
});

test("failed creation preserves the selected seed and provides a non-submit way to recheck", () => {
  const html = render({seed: "sample", error: "暂时无法确认是否创建成功"});
  assert.match(html, /role="alert">暂时无法确认是否创建成功/);
  assert.match(html, /<button[^>]+\btype="button"[^>]*>重新检查会话/);
  assert.match(html, /<input(?=[^>]+value="sample")(?=[^>]+\bchecked)[^>]+>/);
});
