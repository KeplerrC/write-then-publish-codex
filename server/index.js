import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { buildWritingPrompt, validateWriteRequest } from "./prompts.js";
import { cancelTurn, runWritingTurn } from "./codex-service.js";
import { readBridgeItem } from "./bridge.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 4317;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_ANIMATED_WEBP_BODY_BYTES = 64 * 1024 * 1024;
const MAX_ANIMATED_WEBP_FRAMES = 60;
const BRIDGE_FILE = join(ROOT, "server", "runtime", "browser-bridge.json");
const STATIC_ALIASES = {
  "/vendor/jszip.min.js": join(ROOT, "node_modules", "jszip", "dist", "jszip.min.js"),
  "/vendor/lucide.min.js": join(ROOT, "node_modules", "lucide", "dist", "umd", "lucide.min.js"),
};
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".md": "text/markdown; charset=utf-8",
};

function sendJson(response, status, payload) {
  setSecurityHeaders(response);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

function setSecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; "));
}

async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("请求内容过大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function decodeImageSource(source) {
  const value = String(source || "");
  const dataMatch = value.match(/^data:image\/webp;base64,([a-z0-9+/=\s]+)$/i);
  if (dataMatch) return Buffer.from(dataMatch[1], "base64");
  if (!value.startsWith("/assets/")) throw new Error("动态图片必须来自本地 assets 或 WebP Data URL");
  const relativePath = normalize(value).replace(/^[/\\]+/, "");
  const filePath = resolve(join(ROOT, relativePath));
  if (!filePath.startsWith(`${ROOT}/`) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    throw new Error("动态 WebP 文件不存在");
  }
  return filePath;
}

function decodePngDataUrl(source) {
  const match = String(source || "").match(/^data:image\/png;base64,([a-z0-9+/=\s]+)$/i);
  if (!match) throw new Error("卡片底图格式错误");
  return Buffer.from(match[1], "base64");
}

function selectAnimationFrames(delays, pageCount) {
  const step = Math.max(1, Math.ceil(pageCount / MAX_ANIMATED_WEBP_FRAMES));
  const frames = [];
  for (let index = 0; index < pageCount; index += step) {
    const end = Math.min(pageCount, index + step);
    let delay = 0;
    for (let cursor = index; cursor < end; cursor += 1) {
      delay += Number(delays[cursor]) || 100;
    }
    frames.push({ index, delay: Math.max(20, delay) });
  }
  return frames;
}

async function renderAnimatedWebP(body) {
  const base = decodePngDataUrl(body.base);
  const source = decodeImageSource(body.source);
  const placement = body.placement || {};
  const sourceRect = placement.sourceRect || {};
  const left = Math.max(0, Math.round(Number(placement.x) || 0));
  const top = Math.max(0, Math.round(Number(placement.y) || 0));
  const width = Math.max(1, Math.round(Number(placement.width) || 0));
  const height = Math.max(1, Math.round(Number(placement.height) || 0));
  const radius = Math.max(0, Math.round(Number(placement.radius) || 0));

  const baseMeta = await sharp(base).metadata();
  if (!baseMeta.width || !baseMeta.height || left + width > baseMeta.width || top + height > baseMeta.height) {
    throw new Error("动态图片位置超出卡片范围");
  }

  const metadata = await sharp(source, { animated: true, limitInputPixels: false }).metadata();
  const pageCount = Number(metadata.pages) || 1;
  if (pageCount < 2) {
    const error = new Error("这是一张静态 WebP");
    error.code = "STATIC_WEBP";
    throw error;
  }

  const frameWidth = Number(metadata.width) || 1;
  const frameHeight = Number(metadata.pageHeight) || Number(metadata.height) || 1;
  const cropLeft = Math.max(0, Math.min(frameWidth - 1, Math.round(Number(sourceRect.x) || 0)));
  const cropTop = Math.max(0, Math.min(frameHeight - 1, Math.round(Number(sourceRect.y) || 0)));
  const cropWidth = Math.max(1, Math.min(frameWidth - cropLeft, Math.round(Number(sourceRect.width) || frameWidth)));
  const cropHeight = Math.max(1, Math.min(frameHeight - cropTop, Math.round(Number(sourceRect.height) || frameHeight)));
  const selectedFrames = selectAnimationFrames(metadata.delay || [], pageCount);
  const mask = Buffer.from(
    `<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );
  const rawFrames = [];

  for (const frame of selectedFrames) {
    const overlay = await sharp(source, { page: frame.index, limitInputPixels: false })
      .extract({ left: cropLeft, top: cropTop, width: cropWidth, height: cropHeight })
      .resize(width, height, { fit: "fill" })
      .ensureAlpha()
      .composite([{ input: mask, blend: "dest-in" }])
      .png()
      .toBuffer();
    const raw = await sharp(base)
      .ensureAlpha()
      .composite([{ input: overlay, left, top }])
      .raw()
      .toBuffer();
    rawFrames.push(raw);
  }

  return sharp(Buffer.concat(rawFrames), {
    raw: {
      width: baseMeta.width,
      height: baseMeta.height * selectedFrames.length,
      channels: 4,
      pageHeight: baseMeta.height,
    },
  })
    .webp({
      quality: 88,
      effort: 4,
      loop: Number(metadata.loop) || 0,
      delay: selectedFrames.map((frame) => frame.delay),
    })
    .toBuffer();
}

function writeNdjson(response, payload) {
  response.write(`${JSON.stringify(payload)}\n`);
}

function isLocalRequest(request) {
  const address = request.socket.remoteAddress;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function hasAllowedOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return ["127.0.0.1", "localhost", "::1"].includes(url.hostname) && Number(url.port || 80) === PORT;
  } catch {
    return false;
  }
}

async function handleWrite(request, response) {
  if (!isLocalRequest(request) || !hasAllowedOrigin(request)) {
    sendJson(response, 403, { error: "仅允许本机访问" });
    return;
  }

  let body;
  try {
    body = await readJson(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message || "JSON 格式错误" });
    return;
  }

  const validation = validateWriteRequest(body);
  if (!validation.ok) {
    sendJson(response, 400, { error: validation.error });
    return;
  }

  const requestId = randomUUID();
  setSecurityHeaders(response);
  response.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Content-Type-Options": "nosniff",
  });
  writeNdjson(response, { type: "started", requestId });

  response.on("close", () => {
    if (!response.writableEnded) cancelTurn(requestId);
  });

  try {
    const result = await runWritingTurn({
      prompt: buildWritingPrompt(validation.value),
      requestId,
      threadId: validation.value.threadId,
      workingDirectory: join(ROOT, "server", "runtime"),
      onEvent: (event) => writeNdjson(response, event),
    });
    writeNdjson(response, { type: "completed", ...result });
  } catch (error) {
    const aborted = error?.name === "AbortError" || /aborted|cancel/i.test(error?.message || "");
    writeNdjson(response, {
      type: aborted ? "cancelled" : "error",
      error: aborted ? "已停止生成" : (error?.message || "Codex 写作失败"),
    });
  } finally {
    response.end();
  }
}

function serveStatic(request, response) {
  const url = new URL(request.url, `http://${HOST}:${PORT}`);
  const requested = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const safePath = normalize(requested).replace(/^(\.\.(\/|\\|$))+/, "");
  const aliasPath = STATIC_ALIASES[url.pathname];
  const filePath = aliasPath || resolve(join(ROOT, safePath));
  const publicPath = safePath.replace(/^[/\\]+/, "");
  const allowed =
    Boolean(aliasPath) ||
    publicPath === "index.html" ||
    publicPath.startsWith("src/") ||
    publicPath.startsWith("docs/") ||
    publicPath.startsWith("assets/");

  if (!allowed || !filePath.startsWith(`${ROOT}/`) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    sendJson(response, 404, { error: "文件不存在" });
    return;
  }

  setSecurityHeaders(response);
  response.writeHead(200, {
    "Content-Type": MIME_TYPES[extname(filePath).toLowerCase()] || "application/octet-stream",
    "Cache-Control": ["index.html", ".js", ".css"].some((value) =>
      value.startsWith(".") ? extname(filePath) === value : publicPath === value,
    )
      ? "no-store"
      : "public, max-age=3600",
  });
  if (request.method === "HEAD") {
    response.end();
  } else {
    createReadStream(filePath).pipe(response);
  }
}

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/api/health") {
    sendJson(response, 200, {
      ok: true,
      service: "write-then-publish-codex",
      localOnly: HOST === "127.0.0.1",
    });
    return;
  }
  if (request.method === "GET" && request.url === "/api/bridge/latest") {
    if (!isLocalRequest(request) || !hasAllowedOrigin(request)) {
      sendJson(response, 403, { error: "仅允许本机访问" });
      return;
    }
    sendJson(response, 200, { item: await readBridgeItem(BRIDGE_FILE) });
    return;
  }
  if (request.method === "POST" && request.url === "/api/write") {
    await handleWrite(request, response);
    return;
  }
  if (request.method === "POST" && request.url === "/api/render-animated-webp") {
    if (!isLocalRequest(request) || !hasAllowedOrigin(request)) {
      sendJson(response, 403, { error: "仅允许本机访问" });
      return;
    }
    try {
      const body = await readJson(request, MAX_ANIMATED_WEBP_BODY_BYTES);
      const output = await renderAnimatedWebP(body);
      setSecurityHeaders(response);
      response.writeHead(200, {
        "Content-Type": "image/webp",
        "Content-Length": output.length,
        "Cache-Control": "no-store",
      });
      response.end(output);
    } catch (error) {
      sendJson(response, error?.code === "STATIC_WEBP" ? 422 : 400, {
        error: error?.message || "动态 WebP 生成失败",
        code: error?.code || "ANIMATED_WEBP_ERROR",
      });
    }
    return;
  }
  if (request.method === "POST" && request.url === "/api/cancel") {
    if (!isLocalRequest(request) || !hasAllowedOrigin(request)) {
      sendJson(response, 403, { error: "仅允许本机访问" });
      return;
    }
    const body = await readJson(request).catch(() => ({}));
    sendJson(response, 200, { cancelled: cancelTurn(String(body.requestId || "")) });
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { error: "不支持的请求方法" });
    return;
  }
  serveStatic(request, response);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`端口 ${PORT} 已被占用。可使用 PORT=其他端口 npm start。`);
  } else {
    console.error("本地服务启动失败：", error.message);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`写了就发 · Codex 已启动：http://${HOST}:${PORT}`);
  console.log("服务仅监听本机；按 Ctrl+C 停止。");
});
