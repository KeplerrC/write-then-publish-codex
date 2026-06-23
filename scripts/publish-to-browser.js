import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRIDGE_MAX_TEXT_LENGTH, normalizeBridgeItem } from "../server/bridge.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const BRIDGE_FILE = resolve(ROOT, "server", "runtime", "browser-bridge.json");

function parseArgs(argv) {
  const result = { image: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) continue;
    const name = key.slice(2);
    const value = argv[index + 1] || "";
    if (name === "image") result.image.push(value);
    else result[name] = value;
    index += 1;
  }
  return result;
}

function parseImages(values) {
  return values.map((value) => {
    const [id, src, ...nameParts] = String(value).split(":");
    return {
      id,
      src,
      name: nameParts.join(":") || id,
    };
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const text = args.file
    ? await readFile(resolve(process.cwd(), args.file), "utf8")
    : String(args.text || "");
  const item = normalizeBridgeItem({
    revision: randomUUID(),
    text,
    title: args.title,
    mode: args.mode,
    createdAt: new Date().toISOString(),
    images: parseImages(args.image),
    preset: args.preset,
  });

  if (!item) throw new Error("没有可投递的正文");
  if (text.length > BRIDGE_MAX_TEXT_LENGTH) {
    throw new Error(`正文不能超过 ${BRIDGE_MAX_TEXT_LENGTH} 个字符`);
  }

  await mkdir(dirname(BRIDGE_FILE), { recursive: true });
  const temporaryFile = `${BRIDGE_FILE}.${process.pid}.tmp`;
  await writeFile(temporaryFile, `${JSON.stringify(item, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporaryFile, BRIDGE_FILE);
  console.log(`已投递到浏览器草稿：${item.title}`);
  console.log(`revision=${item.revision}`);
}

main().catch((error) => {
  console.error(`投递失败：${error.message}`);
  process.exitCode = 1;
});
