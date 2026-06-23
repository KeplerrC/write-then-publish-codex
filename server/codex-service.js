import { Codex } from "@openai/codex-sdk";

const activeTurns = new Map();
const codex = new Codex();

function threadOptions(workingDirectory) {
  return {
    workingDirectory,
    skipGitRepoCheck: true,
    sandboxMode: "read-only",
    approvalPolicy: "never",
    networkAccessEnabled: false,
    webSearchMode: "disabled",
    modelReasoningEffort: "medium",
  };
}

export function cancelTurn(requestId) {
  const controller = activeTurns.get(requestId);
  if (!controller) return false;
  controller.abort();
  return true;
}

export async function runWritingTurn({
  prompt,
  requestId,
  threadId,
  workingDirectory,
  onEvent,
}) {
  const controller = new AbortController();
  activeTurns.set(requestId, controller);

  try {
    const options = threadOptions(workingDirectory);
    const thread = threadId
      ? codex.resumeThread(threadId, options)
      : codex.startThread(options);
    const { events } = await thread.runStreamed(prompt, { signal: controller.signal });
    let finalText = "";
    let resolvedThreadId = threadId;

    for await (const event of events) {
      if (event.type === "thread.started") {
        resolvedThreadId = event.thread_id;
        onEvent({ type: "thread", threadId: resolvedThreadId });
      } else if (
        (event.type === "item.updated" || event.type === "item.completed") &&
        event.item.type === "agent_message"
      ) {
        finalText = event.item.text;
        onEvent({ type: "draft", text: finalText });
      } else if (event.type === "turn.completed") {
        onEvent({ type: "usage", usage: event.usage });
      } else if (event.type === "turn.failed") {
        throw new Error(event.error?.message || "Codex 写作失败");
      } else if (event.type === "error") {
        throw new Error(event.message || "Codex 连接异常");
      }
    }

    if (!finalText.trim()) {
      throw new Error("Codex 没有返回可用正文");
    }

    return { text: finalText.trim(), threadId: resolvedThreadId };
  } finally {
    activeTurns.delete(requestId);
  }
}
