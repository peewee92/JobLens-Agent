import assert from "node:assert/strict";
import test from "node:test";
import {resolve} from "node:path";
import {authenticatedCloudOwner, cloudIdentityHeaders} from "../lib/cloud-api-identity";
import {privateRouteKind} from "../lib/private-routing";
import {parseWorkspaceSignIn, workspaceCodeRecipients} from "../lib/private-sign-in";
import {hostingOrigin, privateWorkspaceRewrites, publicEntryHref, workspacePath} from "../lib/workspace-path";

const root = resolve(import.meta.dirname, "..");

test("a current managed session authorizes its stable account independently of email verification", () => {
  const user = {id: "account-1", email: "person@example.test", emailVerified: false};
  assert.equal(authenticatedCloudOwner({session: {id: "session"}, user}), "account-1");
  const verifiedUser = {...user, emailVerified: true};
  assert.equal(authenticatedCloudOwner({session: {id: "session"}, user: verifiedUser}), "account-1");
  assert.equal(authenticatedCloudOwner({session: null, user}), null);
  assert.equal(authenticatedCloudOwner({session: {}, user: {...user, id: "../other"}}), null);
  assert.equal(authenticatedCloudOwner({session: {}, user: {...user, email: "invalid"}}), null);
  assert.equal(authenticatedCloudOwner(null), null);
});

test("the independent build preserves route, query and anchor without absorbing public or external links", () => {
  const previous = process.env.NEXT_PUBLIC_JOBLENS_PRIVATE_BUILD;
  try {
    delete process.env.NEXT_PUBLIC_JOBLENS_PRIVATE_BUILD;
    assert.equal(workspacePath("/profile"), "/profile");
    process.env.NEXT_PUBLIC_JOBLENS_PRIVATE_BUILD = "1";
    assert.equal(workspacePath("/"), "/private");
    assert.equal(workspacePath("/jobs?sort=latest#job-list"), "/private/jobs?sort=latest#job-list");
    assert.equal(workspacePath("/api/profile"), "/private/api/profile");
    assert.equal(workspacePath("/private/jobs"), "/private/jobs");
    assert.equal(workspacePath("#job-list"), "#job-list");
    assert.equal(workspacePath("https://example.com/job"), "https://example.com/job");
    assert.equal(workspacePath("//example.com/job"), "//example.com/job");
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_JOBLENS_PRIVATE_BUILD;
    else process.env.NEXT_PUBLIC_JOBLENS_PRIVATE_BUILD = previous;
  }
});

test("individual work surfaces do not expose demo endpoints, model secrets or maintenance", () => {
  for (const path of ["/", "/jobs/one", "/applications/one", "/profile", "/agent/results/run", "/import", "/connect"]) assert.equal(privateRouteKind(path), "page");
  for (const path of ["/demo", "/sample", "/quality", "/evals/profile", "/api/demo/session", "/api/public-session", "/api/byok/model-connection", "/api/local/profile-model/status"]) assert.equal(privateRouteKind(path), "blocked");
  assert.equal(privateRouteKind("/api/ai/connection"), "api");
  assert.equal(privateRouteKind("/api/profile"), "api");
  assert.equal(privateRouteKind("/api/workspace-session"), "session");
  assert.equal(privateRouteKind("/sign-in"), "sign-in");
  assert.equal(hostingOrigin("https://user:secret@cloud.example.com"), null);
  assert.equal(hostingOrigin("http://cloud.example.com"), null);
  assert.equal(hostingOrigin("https://cloud.example.com/private"), null);
  assert.equal(hostingOrigin("http://localhost:3230"), "http://localhost:3230");
});

test("private root reaches the upstream without a trailing slash and links back to the public homepage", () => {
  assert.deepEqual(privateWorkspaceRewrites("https://private.example"), [
    {source: "/private", destination: "https://private.example/private"},
    {source: "/private/:path+", destination: "https://private.example/private/:path+"},
  ]);
  assert.equal(publicEntryHref("https://joblens-agent.vercel.app"), "https://joblens-agent.vercel.app/");
  assert.equal(publicEntryHref("https://joblens-agent.vercel.app/demo"), "/");
});

test("tenant forwarding matches the FastAPI HMAC and binds method and query", () => {
  const secret = "local-signature-contract-fixed-test-only";
  const path = "/api/v1/jobs?offset=0&limit=20";
  const now = 1795076000000;
  const expected = "d8e55e6a4b7f95031007a99b53327c4cbec36787afe44a886997312ff387c6d8";
  const make = (method: string, target: string) => cloudIdentityHeaders(secret, "test-account-1", method, target, now);
  assert.equal(make("GET", path)["X-Joblens-Workspace-Signature"], expected);
  assert.notEqual(make("POST", path)["X-Joblens-Workspace-Signature"], expected);
  assert.notEqual(make("GET", path + "&owner=another")["X-Joblens-Workspace-Signature"], expected);
  assert.throws(() => make("GET", "/api/v1/jobs\ntest"));
});

test("the invited email-code path accepts fixed length text with leading zeros and validates registration", () => {
  const email = "pilot@example.com";
  const recipients = workspaceCodeRecipients(" , PILOT@example.com ,invalid,pilot@example.com, next@example.com");
  assert.deepEqual([...recipients], [email, "next@example.com"]);
  assert.deepEqual([...workspaceCodeRecipients(undefined)], []);
  assert.deepEqual(parseWorkspaceSignIn({mode: "send-code", email: "  PILOT@example.com", ownerId: "not-trusted"}), {mode: "send-code", email});
  assert.deepEqual(parseWorkspaceSignIn({mode: "verify-code", email, code: "009912"}), {mode: "verify-code", email, code: "009912"});
  assert.deepEqual(parseWorkspaceSignIn({email, password: "unchanged secret"}), {mode: "password", email, password: "unchanged secret"});
  assert.deepEqual(parseWorkspaceSignIn({mode: "sign-up", email, password: "long-enough"}), {mode: "sign-up", email, password: "long-enough"});
  assert.deepEqual(parseWorkspaceSignIn({mode: "verify-email", email, code: "001234"}), {mode: "verify-email", email, code: "001234"});
  assert.deepEqual(parseWorkspaceSignIn({mode: "send-verification", email}), {mode: "send-verification", email});
  assert.equal(parseWorkspaceSignIn({mode: "sign-up", email, password: "a".repeat(129)}), null);
  assert.equal(parseWorkspaceSignIn({mode: "verify-email", email, code: "12345"}), null);
  assert.deepEqual(parseWorkspaceSignIn({mode: "send-reset", email}), {mode: "send-reset", email});
  assert.deepEqual(parseWorkspaceSignIn({mode: "reset-password", email, code: "001234", password: "long-enough"}), {mode: "reset-password", email, code: "001234", password: "long-enough"});
  assert.equal(parseWorkspaceSignIn({mode: "reset-password", email, code: "001234", password: "short"}), null);
  assert.equal(parseWorkspaceSignIn({mode: "reset-password", email, code: "12345", password: "long-enough"}), null);
  for (const input of [{mode: "sign-up", email}, {mode: "sign-up", email, password: "short"}, {mode: "verify-code", email, code: 123456},
    {mode: "verify-code", email, code: "A23456"}, {mode: "send-code", email: "a@@example.com"}, null]) {
    assert.equal(parseWorkspaceSignIn(input), null);
  }
});

test("production gateway exposes only the landing and crawler files without bypassing the private boundary", async () => {
  const {NextRequest} = await import("next/server");
  const {proxy} = await import("../proxy");
  const saved = {...process.env};
  try {
    delete process.env.NEXT_PUBLIC_JOBLENS_PRIVATE_BUILD;
    process.env.JOBLENS_PRIVATE_UPSTREAM_URL = "https://private.example";
    const request = (path: string, method = "GET") => proxy(new NextRequest(`https://joblens.example${path}`, {method}));
    for (const path of ["/robots.txt", "/sitemap.xml", "/private", "/private/api/jobs"]) assert.equal(request(path).headers.get("x-middleware-next"), "1");
    const {config} = await import("../proxy");
    assert.ok(config.matcher.some((pattern: string) => pattern.includes("robots\\.txt") && pattern.includes("sitemap\\.xml") && pattern.includes("$")));
    const {default: nextConfig} = await import("../next.config");
    const rewrites = await nextConfig.rewrites?.();
    assert.ok(rewrites && !Array.isArray(rewrites));
    assert.deepEqual(rewrites.beforeFiles?.[0], {source: "/", destination: "/landing"});
    assert.equal(request("/landing").status, 308);
    assert.equal(request("/api/jobs").status, 404);
    assert.equal(request("/", "POST").status, 404);
    assert.equal(request("/jobs").headers.get("location"), "https://joblens.example/private/jobs");
  } finally { process.env = saved; }
});

test("crawler files bypass the edge proxy and contain valid static SEO directives", async () => {
  const {readFile} = await import("node:fs/promises");
  const [robots, sitemap, proxySource] = await Promise.all([
    readFile(resolve(root, "public/robots.txt"), "utf8"),
    readFile(resolve(root, "public/sitemap.xml"), "utf8"),
    readFile(resolve(root, "proxy.ts"), "utf8"),
  ]);
  assert.match(robots, /^User-agent: \*\nAllow: \/\nDisallow: \/api\//);
  assert.match(robots, /Sitemap: https:\/\/joblens-agent\.vercel\.app\/sitemap\.xml\n$/);
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.deepEqual([...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), ["https://joblens-agent.vercel.app/"]);
  assert.ok(proxySource.includes('robots\\\\.txt'));
  assert.ok(proxySource.includes('sitemap\\\\.xml'));

  const previous = process.env.VERCEL_ENV;
  try {
    process.env.VERCEL_ENV = "production";
    const {GET} = await import("../app/landing/route");
    const response = GET();
    const html = await response.text();
    assert.match(html, /<title>岗位匹配、简历优化与面试准备工具 \| JobLens<\/title>/);
    assert.match(html, /rel="canonical" href="https:\/\/joblens-agent\.vercel\.app\/"/);
    assert.equal((html.match(/<h1>/g) ?? []).length, 1);
    assert.doesNotMatch(html, /name="robots" content="noindex/);
    assert.match(html, /用真实经历对照岗位要求，发现差距，做好简历与面试准备。/);
    assert.equal(response.headers.get("cache-control"), "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800");
    const jsonLd = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? "null");
    assert.deepEqual(jsonLd["@graph"].map((entry: {"@type": string}) => entry["@type"]), ["WebSite", "WebApplication"]);
  } finally { if (previous === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = previous; }
});
