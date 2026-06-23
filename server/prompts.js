const ACTION_LABELS = {
  generate: "从零生成完整文章",
  outline: "生成可直接继续创作的标题与提纲",
  continue: "从现有结尾自然续写",
  rewrite: "重写用户选中的文字",
  polish: "润色用户选中的文字",
  shorten: "压缩用户选中的文字",
  expand: "扩写用户选中的文字",
};

const PLATFORM_GUIDANCE = {
  xhs: "适合小红书图文卡片：开头有抓力，段落短，信息密度高，但不要堆砌网络黑话或夸张承诺。",
  wechat: "适合公众号长文：逻辑完整，层次清楚，有自然过渡和可读的长段落。",
  x: "适合 X/Twitter 长帖：观点鲜明、节奏快、句子紧凑，保留可拆分为串文的结构。",
  general: "适合通用中文阅读：准确、自然、结构清楚。",
};

const LENGTH_GUIDANCE = {
  short: "目标约 500–800 个中文字符。",
  medium: "目标约 1000–1600 个中文字符。",
  long: "目标约 2000–3000 个中文字符。",
};

function clean(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

export function validateWriteRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "请求内容必须是 JSON 对象" };
  }

  const action = clean(body.action, 32);
  if (!ACTION_LABELS[action]) {
    return { ok: false, error: "不支持的写作操作" };
  }

  const topic = clean(body.topic, 4000);
  const currentText = clean(body.currentText, 80_000);
  const selection = clean(body.selection, 20_000);
  const instruction = clean(body.instruction, 4000);

  if (action === "generate" && !topic && !instruction) {
    return { ok: false, error: "请先输入主题或写作要求" };
  }
  if (["rewrite", "polish", "shorten", "expand"].includes(action) && !selection) {
    return { ok: false, error: "请先在正文中选中要处理的文字" };
  }
  if (action === "continue" && !currentText) {
    return { ok: false, error: "正文为空，无法续写" };
  }

  return {
    ok: true,
    value: {
      action,
      topic,
      currentText,
      selection,
      instruction,
      platform: PLATFORM_GUIDANCE[body.platform] ? body.platform : "xhs",
      length: LENGTH_GUIDANCE[body.length] ? body.length : "medium",
      threadId: clean(body.threadId, 200) || null,
    },
  };
}

export function buildWritingPrompt(input) {
  const operation = ACTION_LABELS[input.action];
  const outputRule = input.action === "outline"
    ? "输出标题候选、核心角度和分层提纲。"
    : "只输出可直接放进编辑器的 Markdown 正文，不要解释创作过程，不要使用代码围栏。";
  const editRule = ["rewrite", "polish", "shorten", "expand"].includes(input.action)
    ? "只返回选中文字的替代文本，不要返回全文。"
    : input.action === "continue"
      ? "只返回新增的续写部分，不要重复已有正文。"
      : "";

  return [
    "你是中文内容编辑，负责创作可直接发布的高质量内容。",
    "不要调用工具，不要检查本地文件，不要修改文件；只根据本次提示完成写作。",
    `任务：${operation}。`,
    PLATFORM_GUIDANCE[input.platform],
    LENGTH_GUIDANCE[input.length],
    "写作要求：事实与观点边界清楚；避免虚构来源、数据和亲身经历；避免空洞套话；使用自然中文。",
    "格式要求：使用 Markdown；可使用 #、##、加粗和引用；不要生成 HTML；不要加入图片占位符，除非用户明确要求。",
    outputRule,
    editRule,
    input.topic ? `\n主题或目标：\n${input.topic}` : "",
    input.instruction ? `\n额外要求：\n${input.instruction}` : "",
    input.selection ? `\n选中文字：\n---\n${input.selection}\n---` : "",
    input.currentText ? `\n现有正文（仅作为上下文）：\n---\n${input.currentText}\n---` : "",
  ].filter(Boolean).join("\n");
}

export const WRITING_ACTIONS = Object.freeze(Object.keys(ACTION_LABELS));
