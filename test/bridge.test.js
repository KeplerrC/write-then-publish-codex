import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBridgeItem } from "../server/bridge.js";

test("桥接消息需要 revision 和正文", () => {
  assert.equal(normalizeBridgeItem({ text: "正文" }), null);
  assert.equal(normalizeBridgeItem({ revision: "abc" }), null);
});

test("桥接消息只允许替换或追加", () => {
  const item = normalizeBridgeItem({
    revision: "abc",
    text: "正文",
    mode: "unknown",
  });
  assert.equal(item.mode, "replace");
});

test("桥接图片只接受本地 assets 路径", () => {
  const item = normalizeBridgeItem({
    revision: "abc",
    text: "正文",
    images: [
      { id: "good", src: "/assets/generated/good.jpg" },
      { id: "bad", src: "https://example.com/bad.jpg" },
    ],
  });
  assert.deepEqual(item.images, [
    { id: "good", src: "/assets/generated/good.jpg", name: "good" },
  ]);
});

test("桥接仅接受已知排版预设", () => {
  assert.equal(normalizeBridgeItem({
    revision: "a",
    text: "正文",
    preset: "editorial",
  }).preset, "editorial");
  assert.equal(normalizeBridgeItem({
    revision: "c",
    text: "正文",
    preset: "balanced",
  }).preset, "balanced");
  assert.equal(normalizeBridgeItem({
    revision: "b",
    text: "正文",
    preset: "unknown",
  }).preset, null);
});
