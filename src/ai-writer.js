const THREAD_STORAGE_KEY = "writeThenPublishCodexThread.v1";
const BRIDGE_CLIENT_VERSION_KEY = "writeThenPublishBridgeClientVersion.v1";
const BRIDGE_CLIENT_VERSION = "image-bridge-v1";
const BRIDGE_POLL_INTERVAL = 1500;

if (localStorage.getItem(BRIDGE_CLIENT_VERSION_KEY) !== BRIDGE_CLIENT_VERSION) {
  localStorage.setItem(BRIDGE_CLIENT_VERSION_KEY, BRIDGE_CLIENT_VERSION);
}

const elements = {
  connection: document.querySelector("#aiConnectionStatus"),
  topic: document.querySelector("#aiTopicInput"),
  instruction: document.querySelector("#aiInstructionInput"),
  action: document.querySelector("#aiActionSelect"),
  platform: document.querySelector("#aiPlatformSelect"),
  length: document.querySelector("#aiLengthSelect"),
  generate: document.querySelector("#aiGenerateBtn"),
  stop: document.querySelector("#aiStopBtn"),
  status: document.querySelector("#aiWriterStatus"),
  newThread: document.querySelector("#aiNewThreadBtn"),
  draftPanel: document.querySelector("#aiDraftPanel"),
  draft: document.querySelector("#aiDraftOutput"),
  draftMeta: document.querySelector("#aiDraftMeta"),
  apply: document.querySelector("#aiApplyBtn"),
  discard: document.querySelector("#aiDiscardBtn"),
};

const state = {
  abortController: null,
  requestId: null,
  threadId: localStorage.getItem(THREAD_STORAGE_KEY),
  action: null,
  source: null,
  usage: null,
  externalDraft: false,
  externalImages: [],
  externalPreset: null,
  lastBridgeRevision: null,
};

function setConnection(stateName, label) {
  elements.connection.dataset.state = stateName;
  elements.connection.textContent = label;
}

function setBusy(busy) {
  elements.generate.disabled = busy;
  elements.stop.hidden = !busy;
  elements.action.disabled = busy;
  elements.newThread.disabled = busy;
}

function formatUsage(usage) {
  if (!usage) return "";
  const total = Number(usage.input_tokens || 0) + Number(usage.output_tokens || 0);
  return total ? `约 ${total.toLocaleString()} tokens` : "";
}

function selectedActionNeedsSelection(action) {
  return ["rewrite", "polish", "shorten", "expand"].includes(action);
}

async function checkHealth() {
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    if (!response.ok) throw new Error();
    setConnection("ready", "本地服务就绪");
  } catch {
    setConnection("error", "服务未连接");
    elements.status.textContent = "请使用 npm start 启动本地服务。";
    elements.generate.disabled = true;
  }
}

function parseNdjsonStream(response, onMessage) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  return (async () => {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line.trim()) onMessage(JSON.parse(line));
      }
      if (done) {
        if (buffer.trim()) onMessage(JSON.parse(buffer));
        break;
      }
    }
  })();
}

function handleStreamMessage(message) {
  if (message.type === "started") {
    state.requestId = message.requestId;
    elements.status.textContent = "Codex 正在创作…";
  } else if (message.type === "thread") {
    state.threadId = message.threadId;
    localStorage.setItem(THREAD_STORAGE_KEY, message.threadId);
  } else if (message.type === "draft") {
    elements.draftPanel.hidden = false;
    elements.draft.value = message.text;
    elements.status.textContent = "正在接收草稿…";
  } else if (message.type === "usage") {
    state.usage = message.usage;
  } else if (message.type === "completed") {
    state.externalDraft = false;
    elements.draftPanel.hidden = false;
    elements.draft.value = message.text;
    elements.draftMeta.textContent = formatUsage(state.usage);
    elements.status.textContent = "草稿已完成，检查后再应用到正文。";
  } else if (message.type === "cancelled") {
    elements.status.textContent = "已停止生成，当前草稿仍可编辑和应用。";
  } else if (message.type === "error") {
    throw new Error(message.error || "Codex 写作失败");
  }
}

async function generate() {
  const editor = window.WriteThenPublish?.getEditorContext();
  if (!editor) return;
  if (editor.readOnly) {
    elements.status.textContent = "当前是只读说明项目，请先点击右上角“新建图文”。";
    return;
  }

  const action = elements.action.value;
  if (selectedActionNeedsSelection(action) && !editor.selection.trim()) {
    elements.status.textContent = "请先在正文编辑框里选中要处理的文字。";
    return;
  }

  state.action = action;
  state.source = editor;
  state.externalDraft = false;
  state.usage = null;
  state.requestId = null;
  state.abortController = new AbortController();
  elements.draft.value = "";
  elements.draftMeta.textContent = "";
  elements.draftPanel.hidden = true;
  setBusy(true);

  try {
    const response = await fetch("/api/write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: state.abortController.signal,
      body: JSON.stringify({
        action,
        topic: elements.topic.value,
        instruction: elements.instruction.value,
        platform: elements.platform.value,
        length: elements.length.value,
        currentText: editor.text,
        selection: editor.selection,
        threadId: state.threadId,
      }),
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `请求失败（${response.status}）`);
    }
    await parseNdjsonStream(response, handleStreamMessage);
  } catch (error) {
    if (error.name === "AbortError") {
      elements.status.textContent = "已停止生成。";
    } else {
      elements.status.textContent = `生成失败：${error.message}`;
      if (/login|auth|credential|401/i.test(error.message)) {
        elements.status.textContent += " 请先确认本机 Codex 已登录。";
      }
    }
  } finally {
    state.abortController = null;
    state.requestId = null;
    setBusy(false);
  }
}

async function stop() {
  if (state.requestId) {
    fetch("/api/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: state.requestId }),
    }).catch(() => {});
  }
  state.abortController?.abort();
}

function applyDraft() {
  const text = elements.draft.value.trim();
  if (!text || !state.source) return;
  const current = window.WriteThenPublish.getEditorContext();
  if (!state.externalDraft && current.text !== state.source.text) {
    elements.status.textContent = "生成期间正文已经变化。为避免覆盖新内容，请复制草稿或重新生成。";
    return;
  }

  try {
    if (state.externalDraft) {
      window.WriteThenPublish.applyCardPreset(state.externalPreset);
      window.WriteThenPublish.registerImages(state.externalImages);
    }
    if (state.externalDraft && state.action === "continue") {
      window.WriteThenPublish.appendContent(text);
    } else if (state.externalDraft) {
      window.WriteThenPublish.replaceContent(text);
    } else if (selectedActionNeedsSelection(state.action)) {
      window.WriteThenPublish.replaceRange(
        state.source.selectionStart,
        state.source.selectionEnd,
        text,
      );
    } else if (state.action === "continue") {
      window.WriteThenPublish.appendContent(text);
    } else {
      window.WriteThenPublish.replaceContent(text);
    }
    elements.status.textContent = "已应用到正文，并进入原编辑器的撤销历史。";
    elements.draftPanel.hidden = true;
  } catch (error) {
    elements.status.textContent = error.message;
  }
}

function discardDraft() {
  elements.draft.value = "";
  elements.draftPanel.hidden = true;
  elements.status.textContent = "草稿已丢弃，正文没有变化。";
}

function receiveBridgeItem(item) {
  if (!item?.revision || item.revision === state.lastBridgeRevision) return;
  if (state.abortController) return;

  state.lastBridgeRevision = item.revision;
  state.externalDraft = true;
  state.externalImages = item.images || [];
  state.externalPreset = item.preset || null;
  state.action = item.mode === "append" ? "continue" : "generate";
  state.source = window.WriteThenPublish?.getEditorContext() || null;
  window.WriteThenPublish?.registerImages(state.externalImages);
  elements.draft.value = item.text;
  elements.draftMeta.textContent = `来自当前 Codex 对话 · ${item.title || "新草稿"}`;
  elements.draftPanel.hidden = false;
  elements.status.textContent = state.source?.readOnly
    ? "已收到这里发送的草稿。点击“新建图文”后即可应用。"
    : "已自动收到这里发送的草稿，检查后点击“应用到正文”。";
}

async function pollBridge() {
  try {
    const response = await fetch("/api/bridge/latest", { cache: "no-store" });
    if (!response.ok) return;
    const payload = await response.json();
    receiveBridgeItem(payload.item);
  } catch {
    // 健康检查会显示连接状态；轮询失败时保持编辑器可用。
  }
}

function newThread() {
  state.threadId = null;
  localStorage.removeItem(THREAD_STORAGE_KEY);
  elements.status.textContent = "已开始新的 Codex 对话；下一次生成不会继承之前的写作上下文。";
}

elements.generate.addEventListener("click", generate);
elements.stop.addEventListener("click", stop);
elements.apply.addEventListener("click", applyDraft);
elements.discard.addEventListener("click", discardDraft);
elements.newThread.addEventListener("click", newThread);
elements.action.addEventListener("change", () => {
  elements.status.textContent = selectedActionNeedsSelection(elements.action.value)
    ? "请先在下方正文中选中文字，再交给 Codex。"
    : "生成结果会先进入草稿区，不会直接覆盖正文。";
});

checkHealth();
pollBridge();
window.setInterval(pollBridge, BRIDGE_POLL_INTERVAL);
