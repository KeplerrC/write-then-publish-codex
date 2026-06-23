import { readFile } from "node:fs/promises";

export const BRIDGE_MAX_TEXT_LENGTH = 100_000;

export function normalizeBridgeItem(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const revision = String(value.revision || "").trim().slice(0, 100);
  const text = String(value.text || "").trim().slice(0, BRIDGE_MAX_TEXT_LENGTH);
  if (!revision || !text) return null;

  const images = Array.isArray(value.images)
    ? value.images
        .map((image) => {
          const id = String(image?.id || "").trim();
          const src = String(image?.src || "").trim();
          if (!/^[\w-]+$/.test(id) || !src.startsWith("/assets/")) return null;
          return {
            id,
            src,
            name: String(image?.name || id).trim().slice(0, 200),
          };
        })
        .filter(Boolean)
        .slice(0, 12)
    : [];

  return {
    revision,
    text,
    title: String(value.title || "来自 Codex 对话的草稿").trim().slice(0, 200),
    mode: value.mode === "append" ? "append" : "replace",
    createdAt: String(value.createdAt || new Date().toISOString()).slice(0, 40),
    images,
    preset: ["editorial", "balanced"].includes(value.preset) ? value.preset : null,
  };
}

export async function readBridgeItem(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    return normalizeBridgeItem(JSON.parse(raw));
  } catch {
    return null;
  }
}
