/**
 * PhrasExam shared examples API
 * Cloudflare Worker + D1. No account system: contributions are anonymous.
 * The edit token returned on creation is the only way to update or withdraw.
 */

const JSON_CT = "application/json; charset=utf-8";
const MAX = { expression: 240, meaning: 300, sentence: 1200, note: 800 };
const PAGE_DEFAULT = 30;
const PAGE_MAX = 100;
const LIMIT_PER_MINUTE = 8;
const LIMIT_PER_HOUR = 60;

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = origin === "https://garywangzh.github.io" || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  return {
    "Access-Control-Allow-Origin": allowed ? origin : "https://garywangzh.github.io",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(request, data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": JSON_CT, "Cache-Control": "no-store", ...corsHeaders(request), ...extra },
  });
}

function apiError(request, status, code, message) {
  return json(request, { error: { code, message } }, status);
}

function originAllowed(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === "https://garywangzh.github.io" || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
}

function cleanText(value, max, { required = false, multiline = false } = {}) {
  if (value == null) value = "";
  if (typeof value !== "string") throw new Error("INVALID_TEXT");
  if (value.length > max * 2) throw new Error("TOO_LONG");
  let s = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (!multiline) s = s.replace(/\s+/g, " ");
  else s = s.replace(/\n{3,}/g, "\n\n");
  if (s.length > max) throw new Error("TOO_LONG");
  if (required && !s) throw new Error("REQUIRED");
  return s;
}

function parseExample(body) {
  try {
    const expression = cleanText(body.expression, MAX.expression, { required: true });
    const meaning = cleanText(body.meaning, MAX.meaning);
    const sentence = cleanText(body.sentence, MAX.sentence, { required: true, multiline: true });
    return { expression, meaning, sentence };
  } catch (error) {
    if (error.message === "TOO_LONG") throw new Error("One of the fields is too long.");
    if (error.message === "REQUIRED") throw new Error("Expression and your own sentence are both required.");
    throw new Error("Invalid text fields.");
  }
}

async function sha256Hex(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomEditToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function publicItem(row) {
  return {
    id: row.id,
    expression: row.expression,
    meaning: row.meaning || "",
    sentence: row.sentence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function likePattern(value) {
  return "%" + value.replace(/[\\%_]/g, "\\$&") + "%";
}

async function enforceWriteLimit(request, env, ctx) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const salt = env.RATE_SALT || "phrasexam-local-salt";
  const ipHash = await sha256Hex(`${ip}:${salt}`);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM rate_events WHERE ip_hash = ? AND created_at >= ?) AS last_minute,
       (SELECT COUNT(*) FROM rate_events WHERE ip_hash = ? AND created_at >= ?) AS last_hour`
  )
    .bind(ipHash, now - 60_000, ipHash, now - 3_600_000)
    .first();
  if ((row?.last_minute || 0) >= LIMIT_PER_MINUTE || (row?.last_hour || 0) >= LIMIT_PER_HOUR) {
    return false;
  }
  await env.DB.prepare("INSERT INTO rate_events (ip_hash, created_at) VALUES (?, ?)").bind(ipHash, now).run();
  if (Math.random() < 0.04) {
    ctx.waitUntil(env.DB.prepare("DELETE FROM rate_events WHERE created_at < ?").bind(now - 86_400_000).run().catch(() => {}));
  }
  return true;
}

async function listExamples(request, env, url) {
  const params = new URLSearchParams(url.searchParams);
  const q = cleanText(params.get("q") || "", 80).toLocaleLowerCase();
  const limit = Math.min(PAGE_MAX, Math.max(1, Number.parseInt(params.get("limit") || String(PAGE_DEFAULT), 10) || PAGE_DEFAULT));
  const offset = Math.min(10_000, Math.max(0, Number.parseInt(params.get("offset") || "0", 10) || 0));
  let where = "";
  let args = [];
  if (q) {
    where = "WHERE (expression LIKE ? ESCAPE '\\' OR meaning LIKE ? ESCAPE '\\' OR sentence LIKE ? ESCAPE '\\')";
    const p = likePattern(q);
    args = [p, p, p];
  }
  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM shared_examples ${where}`).bind(...args).first();
  const rows = await env.DB.prepare(
    `SELECT id, expression, meaning, sentence, created_at, updated_at
       FROM shared_examples ${where}
       ORDER BY updated_at DESC, id DESC
       LIMIT ? OFFSET ?`
  )
    .bind(...args, limit, offset)
    .all();
  return json(request, {
    items: (rows.results || []).map(publicItem),
    total: totalRow?.total || 0,
    limit,
    offset,
  });
}

async function createExample(request, env, ctx) {
  const allowed = await enforceWriteLimit(request, env, ctx);
  if (!allowed) return apiError(request, 429, "rate_limited", "Too many submissions from this connection. Please try again shortly.");
  let body;
  try {
    body = await request.json();
  } catch {
    return apiError(request, 400, "invalid_json", "Request body must be JSON.");
  }
  let data;
  try {
    data = parseExample(body);
  } catch (error) {
    return apiError(request, 400, "invalid_fields", error.message);
  }
  let id = "";
  let editToken = "";
  if (body.id !== undefined || body.editToken !== undefined) {
    if (typeof body.id !== "string" || typeof body.editToken !== "string") {
      return apiError(request, 400, "invalid_fields", "Client-supplied id and editToken must both be strings.");
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.id)) {
      return apiError(request, 400, "invalid_fields", "Client-supplied id is not a valid UUID.");
    }
    if (!/^[0-9a-f]{32,128}$/i.test(body.editToken)) {
      return apiError(request, 400, "invalid_fields", "Client-supplied editToken is not valid.");
    }
    id = body.id.toLowerCase();
    editToken = body.editToken.toLowerCase();
    const byId = await env.DB.prepare("SELECT * FROM shared_examples WHERE id = ?").bind(id).first();
    if (byId) {
      const incomingHash = await sha256Hex(editToken);
      if (byId.edit_token_hash === incomingHash) {
        if (byId.expression === data.expression && byId.meaning === data.meaning && byId.sentence === data.sentence) {
          // Idempotent retry: the first response was lost, but the record exists.
          return json(request, { item: publicItem(byId), editToken, replayed: true }, 200);
        }
        const duplicate = await env.DB.prepare(
          "SELECT id FROM shared_examples WHERE id <> ? AND lower(expression) = lower(?) AND lower(sentence) = lower(?) LIMIT 1"
        )
          .bind(id, data.expression, data.sentence)
          .first();
        if (duplicate) return apiError(request, 409, "duplicate", "This expression and sentence are already shared.");
        const now = Date.now();
        await env.DB.prepare(
          "UPDATE shared_examples SET expression = ?, meaning = ?, sentence = ?, updated_at = ? WHERE id = ? AND edit_token_hash = ?"
        )
          .bind(data.expression, data.meaning, data.sentence, now, id, incomingHash)
          .run();
        // Also covers a retry after the local sentence was edited.
        return json(request, { item: { id, ...data, createdAt: byId.created_at, updatedAt: now }, editToken, replayed: true }, 200);
      }
      return apiError(request, 409, "id_conflict", "That contribution id is already in use.");
    }
  } else {
    id = crypto.randomUUID();
    editToken = randomEditToken();
  }
  const duplicate = await env.DB.prepare(
    "SELECT id FROM shared_examples WHERE lower(expression) = lower(?) AND lower(sentence) = lower(?) LIMIT 1"
  )
    .bind(data.expression, data.sentence)
    .first();
  if (duplicate) return apiError(request, 409, "duplicate", "This expression and sentence are already shared.");
  const hash = await sha256Hex(editToken);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO shared_examples (id, expression, meaning, sentence, edit_token_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, data.expression, data.meaning, data.sentence, hash, now, now)
    .run();
  return json(
    request,
    {
      item: { id, ...data, createdAt: now, updatedAt: now },
      editToken,
    },
    201
  );
}

async function updateExample(request, env, ctx, id) {
  const existing = await env.DB.prepare("SELECT * FROM shared_examples WHERE id = ?").bind(id).first();
  if (!existing) return apiError(request, 404, "not_found", "Shared example not found.");
  let body;
  try {
    body = await request.json();
  } catch {
    return apiError(request, 400, "invalid_json", "Request body must be JSON.");
  }
  if (typeof body?.editToken !== "string" || !body.editToken) return apiError(request, 403, "forbidden", "An edit token is required.");
  const hash = await sha256Hex(body.editToken);
  if (hash !== existing.edit_token_hash) return apiError(request, 403, "forbidden", "The edit token is not valid for this example.");
  let data;
  try {
    data = parseExample(body);
  } catch (error) {
    return apiError(request, 400, "invalid_fields", error.message);
  }
  const allowed = await enforceWriteLimit(request, env, ctx);
  if (!allowed) return apiError(request, 429, "rate_limited", "Too many submissions from this connection. Please try again shortly.");
  const duplicate = await env.DB.prepare(
    "SELECT id FROM shared_examples WHERE id <> ? AND lower(expression) = lower(?) AND lower(sentence) = lower(?) LIMIT 1"
  )
    .bind(id, data.expression, data.sentence)
    .first();
  if (duplicate) return apiError(request, 409, "duplicate", "This expression and sentence are already shared.");
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE shared_examples SET expression = ?, meaning = ?, sentence = ?, updated_at = ? WHERE id = ? AND edit_token_hash = ?"
  )
    .bind(data.expression, data.meaning, data.sentence, now, id, hash)
    .run();
  return json(request, { item: { id, ...data, createdAt: existing.created_at, updatedAt: now } });
}

async function deleteExample(request, env, id) {
  const existing = await env.DB.prepare("SELECT id, edit_token_hash FROM shared_examples WHERE id = ?").bind(id).first();
  if (!existing) return apiError(request, 404, "not_found", "Shared example not found.");
  let body;
  try {
    body = await request.json();
  } catch {
    return apiError(request, 400, "invalid_json", "Request body must be JSON.");
  }
  if (typeof body?.editToken !== "string" || !body.editToken) return apiError(request, 403, "forbidden", "An edit token is required.");
  const hash = await sha256Hex(body.editToken);
  if (hash !== existing.edit_token_hash) return apiError(request, 403, "forbidden", "The edit token is not valid for this example.");
  await env.DB.prepare("DELETE FROM shared_examples WHERE id = ? AND edit_token_hash = ?").bind(id, hash).run();
  return json(request, { ok: true, id });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (!originAllowed(request)) return apiError(request, 403, "origin_not_allowed", "This origin is not allowed to use the shared examples API.");
    try {
      if (url.pathname === "/health" && request.method === "GET") {
        return json(request, { ok: true, service: "phrasexam-api", time: Date.now() });
      }
      if (url.pathname === "/api/examples") {
        if (request.method === "GET") return await listExamples(request, env, url);
        if (request.method === "POST") return await createExample(request, env, ctx);
        return apiError(request, 405, "method_not_allowed", "Use GET or POST for this endpoint.");
      }
      const match = url.pathname.match(/^\/api\/examples\/([^/]+)$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return apiError(request, 400, "invalid_id", "Invalid shared example id.");
        if (request.method === "PUT") return await updateExample(request, env, ctx, id);
        if (request.method === "DELETE") return await deleteExample(request, env, id);
        return apiError(request, 405, "method_not_allowed", "Use PUT or DELETE for this endpoint.");
      }
      return apiError(request, 404, "not_found", "Endpoint not found.");
    } catch (error) {
      console.error("PhrasExam API error", error?.stack || error);
      return apiError(request, 500, "internal_error", "The shared examples service hit an unexpected error.");
    }
  },
};
