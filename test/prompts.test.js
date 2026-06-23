import test from "node:test";
import assert from "node:assert/strict";
import { buildWritingPrompt, validateWriteRequest } from "../server/prompts.js";

test("生成任务必须提供主题或要求", () => {
  const result = validateWriteRequest({ action: "generate" });
  assert.equal(result.ok, false);
});

test("改写任务必须提供选区", () => {
  const result = validateWriteRequest({ action: "rewrite", topic: "更有力" });
  assert.equal(result.ok, false);
});

test("写作提示要求只输出 Markdown 成品", () => {
  const result = validateWriteRequest({
    action: "generate",
    topic: "如何建立阅读习惯",
    platform: "xhs",
    length: "short",
  });
  assert.equal(result.ok, true);
  const prompt = buildWritingPrompt(result.value);
  assert.match(prompt, /只输出可直接放进编辑器的 Markdown 正文/);
  assert.match(prompt, /如何建立阅读习惯/);
});

test("续写提示不允许重复原文", () => {
  const result = validateWriteRequest({
    action: "continue",
    currentText: "已有正文",
  });
  assert.equal(result.ok, true);
  assert.match(buildWritingPrompt(result.value), /不要重复已有正文/);
});
