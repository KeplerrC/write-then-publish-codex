import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const appSource = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
const htmlSource = await readFile(new URL("../index.html", import.meta.url), "utf8");
const serverSource = await readFile(new URL("../server/index.js", import.meta.url), "utf8");

test("图片选择器明确接受 WebP", () => {
  assert.match(htmlSource, /accept="[^"]*image\/webp[^"]*"/);
  assert.match(htmlSource, /accept="[^"]*\.webp[^"]*"/);
});

test("图片导入会校验并解码 WebP", () => {
  assert.match(appSource, /SUPPORTED_INPUT_IMAGE_TYPES[\s\S]*image\/webp/);
  assert.match(appSource, /SUPPORTED_INPUT_IMAGE_EXTENSIONS[\s\S]*\.webp/);
  assert.match(appSource, /await loadImage\(src\)/);
});

test("静态资源服务以 WebP MIME 类型响应且扩展名不区分大小写", () => {
  assert.match(serverSource, /"\.webp": "image\/webp"/);
  assert.match(serverSource, /extname\(filePath\)\.toLowerCase\(\)/);
});

test("含 Animated WebP 的卡片使用多帧 WebP 导出接口", () => {
  assert.match(appSource, /\/api\/render-animated-webp/);
  assert.match(appSource, /filename\.replace\(\/\\\.png\$\/i, "\.webp"\)/);
  assert.match(serverSource, /MAX_ANIMATED_WEBP_FRAMES/);
  assert.match(serverSource, /\.webp\(\{[\s\S]*delay:/);
});
