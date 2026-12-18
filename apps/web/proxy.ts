import {NextRequest, NextResponse} from "next/server";
import {DEMO_COOKIE, demoOriginAllowed, isDemoDestination, publicDemoEnabled} from "@/lib/public-demo";
import {WORKSPACE_SESSION_COOKIE} from "@/lib/cloud-api-identity";
import {hostingOrigin, isPrivateWorkspaceBuild, PRIVATE_WORKSPACE_PATH, workspacePath} from "@/lib/workspace-path";
import {PRIVATE_SIGN_IN_HEADER, privateResponseHeaders, privateRouteKind} from "@/lib/private-routing";

function privateProxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const kind = privateRouteKind(path);
  const headers = privateResponseHeaders();
  const origin = hostingOrigin(process.env.JOBLENS_CLOUD_FRONTEND_ORIGIN);
  if (!origin || kind === "blocked") return new NextResponse(null, {status: 404, headers});
  if (!["GET", "HEAD"].includes(request.method) && request.headers.get("origin") !== origin) {
    return NextResponse.json({error: {code: "workspace_origin_rejected", message: "请在 JobLens 个人工作台中重新操作。"}}, {status: 403, headers});
  }
  // This is just an early navigation check. Only a server-verified account can read or modify the database.
  if (kind !== "sign-in" && kind !== "session" && !request.cookies.has(WORKSPACE_SESSION_COOKIE)) {
    if (kind === "api") return NextResponse.json({error: {code: "workspace_sign_in_required", message: "请先登录个人工作台。"}}, {status: 401, headers});
    return NextResponse.redirect(new URL(workspacePath("/sign-in"), origin), {headers});
  }
  const forwarded = new Headers(request.headers);
  forwarded.delete(PRIVATE_SIGN_IN_HEADER);
  if (kind === "sign-in") forwarded.set(PRIVATE_SIGN_IN_HEADER, "1");
  return NextResponse.next({request: {headers: forwarded}, headers});
}

export function proxy(request: NextRequest) {
  if (isPrivateWorkspaceBuild()) return privateProxy(request);
  const path = request.nextUrl.pathname;
  const isRead = request.method === "GET" || request.method === "HEAD";
  // The production gateway serves only the personal app. Demo deployments have no upstream.
  if (hostingOrigin(process.env.JOBLENS_PRIVATE_UPSTREAM_URL) && !path.startsWith("/_next/")) {
    if (path === PRIVATE_WORKSPACE_PATH || path.startsWith(PRIVATE_WORKSPACE_PATH + "/")) return NextResponse.next();
    if (isRead && (path === "/robots.txt" || path === "/sitemap.xml")) return NextResponse.next();
    if (isRead && path === "/landing") return NextResponse.redirect(new URL("/", request.url), 308);
    if (!isRead || path.startsWith("/api/")) return new NextResponse(null, {status: 404});
    const next = request.nextUrl.clone();
    next.pathname = PRIVATE_WORKSPACE_PATH + (path !== "/" && privateRouteKind(path) === "page" ? path : "");
    return NextResponse.redirect(next, 307);
  }
  if (path === "/demo") {
    if (!isRead) return new NextResponse(null, {status: 404});
    const destination = request.nextUrl.clone();
    destination.pathname = "/";
    return NextResponse.redirect(destination, 308);
  }
  // Never fall through to the hosted HTML fallback for retired session endpoints.
  if (path === "/api/demo/session" || path === "/api/byok/demo/session") {
    return new NextResponse(null, {status: 404});
  }
  if (!publicDemoEnabled()) return NextResponse.next();
  if (!isRead &&
      !demoOriginAllowed(request.headers.get("origin"), process.env.JOBLENS_DEMO_FRONTEND_ORIGIN)) {
    return NextResponse.json({error: {code: "demo_origin_rejected", message: "请求来源无效。"}}, {status: 403});
  }
  if (path === "/connect" || path === "/sample" || path === "/api/public-session" || isDemoDestination(path)) return NextResponse.next();
  // Let the backend answer this precise read without a cookie so it can wake
  // before a visitor creates a session. The backend still checks session access.
  if (request.method === "GET" && path === "/api/byok/model-connection") return NextResponse.next();
  if (!request.cookies.get(DEMO_COOKIE)?.value) {
    if (path.startsWith("/api/")) return NextResponse.json({error: {code: "demo_session_expired", message: "演示已结束，请重新开始样本体验。"}}, {status: 410});
    return NextResponse.redirect(new URL("/", request.url));
  }
  // Public visitors cannot upload private files or access administration screens.
  if (/^\/(?:evals|quality|import)(?:\/|$)/.test(path)) return NextResponse.redirect(new URL("/", request.url));
  return NextResponse.next();
}

// Keep public crawl files and the gateway homepage outside request-time proxy work.
export const config = {matcher: ["/((?!_next/static|_next/image|favicon.ico|robots\\.txt|sitemap\\.xml|$).*)"]};
