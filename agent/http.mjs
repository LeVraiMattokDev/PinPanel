import { timingSafeEqual } from "node:crypto";
import { HttpError } from "./lib.mjs";

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function isLocalAddress(address = "") {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1" || address.endsWith(":127.0.0.1");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function allowedOrigins() {
  return String(process.env.PINPANEL_UI_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function originAllowed(origin) {
  if (!origin) return true;
  return LOCAL_ORIGIN.test(origin) || allowedOrigins().includes(origin);
}

/**
 * Sans jeton, l'agent n'accepte que les clients locaux et les origines locales.
 * Avec un jeton, l'en-tête Authorization fait foi (comparaison à temps constant).
 */
export function authorize(req, token) {
  if (!originAllowed(req.headers.origin)) return false;
  if (token) {
    const header = String(req.headers.authorization || "");
    if (!header.startsWith("Bearer ")) return false;
    return safeEqual(header.slice(7), token);
  }
  return isLocalAddress(req.socket.remoteAddress || "");
}

export function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && originAllowed(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "origin");
    res.setHeader("access-control-allow-headers", "authorization, content-type");
    res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader("access-control-max-age", "600");
  }
}

export function sendJson(res, status, value, headers = {}) {
  if (res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(value ?? null));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(payload);
}

export async function readBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Requête trop volumineuse");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value === null || typeof value !== "object") throw new SyntaxError("objet attendu");
    return value;
  } catch {
    throw new HttpError(400, "JSON invalide");
  }
}

/** Limiteur de débit à seau de jetons, par adresse IP, pour les requêtes mutantes. */
export function createRateLimiter({ capacity = 60, refillPerSecond = 1 } = {}) {
  const buckets = new Map();
  return function take(key) {
    const now = Date.now();
    const bucket = buckets.get(key) ?? { tokens: capacity, at: now };
    bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.at) / 1000) * refillPerSecond);
    bucket.at = now;
    if (buckets.size > 1000) buckets.clear();
    if (bucket.tokens < 1) {
      buckets.set(key, bucket);
      return false;
    }
    bucket.tokens -= 1;
    buckets.set(key, bucket);
    return true;
  };
}

/** Table de routage minimale: `METHOD /api/servers/:id/action`. */
export function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const segments = pattern.split("/").filter(Boolean);
    routes.push({ method, segments, handler });
  };
  return {
    get: (pattern, handler) => add("GET", pattern, handler),
    post: (pattern, handler) => add("POST", pattern, handler),
    put: (pattern, handler) => add("PUT", pattern, handler),
    patch: (pattern, handler) => add("PATCH", pattern, handler),
    delete: (pattern, handler) => add("DELETE", pattern, handler),
    match(method, pathname) {
      const parts = pathname.split("/").filter(Boolean);
      let methodMismatch = false;
      for (const route of routes) {
        if (route.segments.length !== parts.length) continue;
        const params = {};
        let matched = true;
        for (const [index, segment] of route.segments.entries()) {
          if (segment.startsWith(":")) params[segment.slice(1)] = decodeURIComponent(parts[index]);
          else if (segment !== parts[index]) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
        if (route.method !== method) {
          methodMismatch = true;
          continue;
        }
        return { handler: route.handler, params };
      }
      if (methodMismatch) throw new HttpError(405, "Méthode non autorisée");
      return null;
    },
  };
}
