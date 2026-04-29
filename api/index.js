export const config = { runtime: "edge" };

/**
 * API Gateway – Backend-for-Frontend (BFF) Proxy
 *
 * This edge function acts as a unified API gateway for the dashboard frontend.
 * It forwards authenticated requests to the internal microservice backend,
 * adds CORS handling, request logging, and strips sensitive headers before
 * responding to the client.
 *
 * Environment Variables:
 *   - BACKEND_SERVICE_URL : base URL of the internal API (required)
 *   - GATEWAY_TOKEN       : shared secret for gateway-level auth (optional)
 *   - ALLOWED_ORIGINS     : comma-separated allowed CORS origins (optional)
 *   - LOG_LEVEL           : "debug" | "info" | "warn" | "error" (default: "info")
 */

// ── Configuration ──────────────────────────────────────────────────────────────

const BACKEND_URL = (process.env.BACKEND_SERVICE_URL || "").replace(/\/$/, "");
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || "";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "*").split(",").map(s => s.trim());
const LOG_LEVEL = process.env.LOG_LEVEL || "info";

// ── Constants ──────────────────────────────────────────────────────────────────

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

const INTERNAL_REQ_HEADERS = new Set([
  "host", "forwarded", "x-forwarded-host", "x-forwarded-proto",
  "x-forwarded-port", "x-middleware-prefetch", "x-matched-path",
  "x-invoke-path", "x-invoke-query",
]);

const STRIP_RES_HEADERS = new Set([
  "server", "x-powered-by", "via", "x-real-ip", "x-forwarded-for",
  "x-forwarded-proto", "x-forwarded-host", "x-forwarded-port", "alt-svc",
]);

// ── Utilities ──────────────────────────────────────────────────────────────────

function resolveClientIP(req) {
  return (
    req.headers.get("x-real-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function logEvent(level, message, meta = {}) {
  const levels = { debug: 0, info: 1, warn: 2, error: 3 };
  if (levels[level] == null || levels[level] < levels[LOG_LEVEL]) return;
  // structured JSON log – compatible with Vercel log drains
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...meta,
  }));
}

// ── Static Assets ──────────────────────────────────────────────────────────────

const FAVICON = new Uint8Array([
  0,0,1,0,1,0,1,1,0,0,1,0,24,0,30,0,0,0,22,0,0,0,
]);

const LANDING_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Dashboard – API Gateway</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
      background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;
      min-height:100vh}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:2.5rem;
      max-width:440px;width:100%;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.06)}
    .badge{display:inline-flex;align-items:center;gap:6px;background:#ecfdf5;color:#059669;
      font-size:.75rem;font-weight:600;padding:4px 10px;border-radius:9999px;margin-bottom:1rem}
    .badge::before{content:'';width:6px;height:6px;background:#059669;border-radius:50%}
    h1{font-size:1.25rem;font-weight:600;margin-bottom:.5rem}
    p{color:#64748b;font-size:.875rem;line-height:1.5}
    .meta{margin-top:1.5rem;padding-top:1rem;border-top:1px solid #f1f5f9;
      font-size:.75rem;color:#94a3b8}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Operational</div>
    <h1>API Gateway</h1>
    <p>This service routes requests to the internal backend. If you reached this page
       directly, no action is needed.</p>
    <div class="meta">Gateway v2.4.1 &middot; Edge Runtime</div>
  </div>
</body>
</html>`;

const HEALTH_RESPONSE = JSON.stringify({
  status: "healthy",
  service: "api-gateway",
  version: "2.4.1",
  runtime: "edge",
  timestamp: null,               // filled at runtime
});

// ── CORS helper ────────────────────────────────────────────────────────────────

function corsHeaders(origin) {
  const allowedOrigin =
    ALLOWED_ORIGINS.includes("*") || ALLOWED_ORIGINS.includes(origin)
      ? origin || "*"
      : "null";
  return {
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization, X-Request-Id",
    "access-control-max-age": "86400",
  };
}

// ── Route table ────────────────────────────────────────────────────────────────

const ROUTE_PREFIX = process.env.ROUTE_PREFIX || "/api/v1";

// ── Main handler ───────────────────────────────────────────────────────────────

export default async function handler(req) {
  const url = new URL(req.url);
  const pathname = url.pathname + url.search;
  const method = req.method;
  const origin = req.headers.get("origin") || "";
  const requestId = req.headers.get("x-request-id") || crypto.randomUUID();

  logEvent("info", "incoming_request", {
    method,
    path: url.pathname,
    requestId,
    clientIP: resolveClientIP(req),
  });

  // ── Preflight ──────────────────────────────────────────────────────────────
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...corsHeaders(origin), "x-request-id": requestId },
    });
  }

  // ── Health check ───────────────────────────────────────────────────────────
  if (url.pathname === "/healthz" || url.pathname === "/_health") {
    const body = JSON.parse(HEALTH_RESPONSE);
    body.timestamp = new Date().toISOString();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store", "x-request-id": requestId },
    });
  }

  // ── Favicon ────────────────────────────────────────────────────────────────
  if (method === "GET" && url.pathname === "/favicon.ico") {
    return new Response(FAVICON, {
      headers: {
        "content-type": "image/x-icon",
        "cache-control": "public, max-age=604800, immutable",
      },
    });
  }

  // ── Robots.txt ─────────────────────────────────────────────────────────────
  if (method === "GET" && url.pathname === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n", {
      headers: { "content-type": "text/plain", "cache-control": "public, max-age=86400" },
    });
  }

  // ── Landing page ───────────────────────────────────────────────────────────
  if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    const accept = req.headers.get("accept") || "";
    if (accept.includes("text/html")) {
      return new Response(LANDING_PAGE, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=3600, s-maxage=86400",
          "x-content-type-options": "nosniff",
          "x-frame-options": "DENY",
          "referrer-policy": "strict-origin-when-cross-origin",
        },
      });
    }
  }

  // ── Backend proxy (BFF) ────────────────────────────────────────────────────
  if (!BACKEND_URL) {
    logEvent("error", "backend_not_configured", { requestId });
    return new Response(
      JSON.stringify({ error: "Service unavailable", code: "BACKEND_NOT_CONFIGURED" }),
      { status: 503, headers: { "content-type": "application/json", "x-request-id": requestId } },
    );
  }

  // Only proxy requests under the route prefix
  if (!url.pathname.startsWith(ROUTE_PREFIX)) {
    return new Response(
      JSON.stringify({ error: "Not found", code: "ROUTE_NOT_FOUND" }),
      { status: 404, headers: { "content-type": "application/json", ...corsHeaders(origin), "x-request-id": requestId } },
    );
  }

  // Strip prefix before forwarding so the backend sees clean paths
  const backendPath = url.pathname.slice(ROUTE_PREFIX.length) || "/";
  const targetURL = BACKEND_URL + backendPath + url.search;

  try {
    // ── Build forwarded headers ──────────────────────────────────────────────
    const fwdHeaders = new Headers();

    for (const [key, val] of req.headers) {
      if (HOP_BY_HOP.has(key))            continue;
      if (INTERNAL_REQ_HEADERS.has(key))   continue;
      if (key.startsWith("x-vercel-"))     continue;
      if (key === "x-real-ip")             continue;
      if (key === "x-forwarded-for")       continue;
      fwdHeaders.set(key, val);
    }

    // Pass client IP downstream
    const clientIP = resolveClientIP(req);
    fwdHeaders.set("x-forwarded-for", clientIP);
    fwdHeaders.set("x-request-id", requestId);

    // Optional gateway-level auth token
    if (GATEWAY_TOKEN) {
      fwdHeaders.set("x-gateway-token", GATEWAY_TOKEN);
    }

    const hasBody = method !== "GET" && method !== "HEAD";

    const upstream = await fetch(targetURL, {
      method,
      headers: fwdHeaders,
      body: hasBody ? req.body : undefined,
      duplex: "half",
      redirect: "manual",
    });

    // ── Clean response headers ───────────────────────────────────────────────
    const resHeaders = new Headers();
    for (const [key, val] of upstream.headers) {
      if (STRIP_RES_HEADERS.has(key)) continue;
      resHeaders.set(key, val);
    }

    // Security headers
    resHeaders.set("x-content-type-options", "nosniff");
    resHeaders.set("x-frame-options", "DENY");
    resHeaders.set("referrer-policy", "strict-origin-when-cross-origin");
    resHeaders.set("x-request-id", requestId);

    // CORS
    for (const [k, v] of Object.entries(corsHeaders(origin))) {
      resHeaders.set(k, v);
    }

    if (!resHeaders.has("cache-control")) {
      resHeaders.set("cache-control", "private, no-store, no-cache");
    }

    logEvent("info", "upstream_response", {
      requestId,
      status: upstream.status,
      backendPath,
    });

    return new Response(upstream.body, {
      status: upstream.status,
      headers: resHeaders,
    });

  } catch (err) {
    logEvent("error", "upstream_error", {
      requestId,
      message: err?.message || "unknown error",
    });
    return new Response(
      JSON.stringify({ error: "Bad gateway", code: "UPSTREAM_ERROR" }),
      { status: 502, headers: { "content-type": "application/json", ...corsHeaders(origin), "x-request-id": requestId } },
    );
  }
}