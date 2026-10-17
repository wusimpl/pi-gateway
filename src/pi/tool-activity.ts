import path from "node:path";
import { existsSync } from "node:fs";
import type { ToolCallsDisplayMode } from "../types.js";

export interface ToolCallState {
  toolCallId: string;
  toolName: string;
  status: "running" | "done" | "error" | "interrupted";
  argsSummary?: string;
  resultSummary?: string;
  object?: string;
}

const labels: Record<string, string> = {
  bash: "执行", read: "读取", write: "写入", edit: "修改", grep: "搜索文本",
  find: "查找文件", ls: "列出目录", web_search: "搜索网页", exa_search: "搜索资料",
  webclaw: "读取网页", feishu_doc_create: "创建文档", feishu_doc_read: "读取文档",
  feishu_doc_append: "追加文档", feishu_doc_replace: "更新文档",
  feishu_doc_delete_blocks: "删除文档内容", feishu_doc_delete_document: "删除文档",
  feishu_folder_create: "创建文件夹", feishu_file_send: "发送文件",
  feishu_image_send: "发送图片", feishu_message_send: "发送消息",
  cron_task: "定时任务", ask_user_choice: "等待选择",
};

function compact(value: string, limit: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function activityPath(value: string, cwd: string): string {
  if (!path.isAbsolute(value)) return value;
  const relative = path.relative(cwd, value);
  if (relative === "") return ".";
  if (relative !== ".." && !relative.startsWith(`..${path.sep}`)) return relative;
  // Only shorten an external path when a real repository boundary is identifiable.
  for (let directory = value; directory !== path.dirname(directory); directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, ".git"))) {
      return path.join(path.basename(directory), path.relative(directory, value));
    }
  }
  return value;
}

export function compactActivityPath(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const separator = value.lastIndexOf(path.sep);
  if (separator < 0) return compact(value, limit);
  const tail = value.slice(separator + 1);
  const head = value.slice(0, value.indexOf(path.sep, value.startsWith(path.sep) ? 1 : 0));
  const suffix = `${path.sep}…${path.sep}${tail}`;
  if (head.length + suffix.length <= limit) return head + suffix;
  // Even an unusually long basename keeps its ending (including the extension).
  const prefix = `${head.slice(0, Math.min(head.length, Math.floor(limit / 3)))}${path.sep}…${path.sep}`;
  return prefix + tail.slice(-(limit - prefix.length));
}

export function toolCommandObject(command: string, cwd: string): string {
  // Recognize only one literal cd operand and &&. Shell expansion/escapes stay untouched.
  if (/[\r\n]/.test(command)) return command;
  const match = command.match(/^\s*cd\s+(?:'([^'\n]+)'|"([^"$`\\\n]+)"|([^\s'"\\$`;&|<>()*?\[\]{}!~]+))\s*&&\s*(\S[\s\S]*)$/);
  if (!match) return command;
  const directory = match[1] ?? match[2] ?? match[3];
  if (directory.startsWith("-")) return command;
  const label = path.basename(path.resolve(cwd, directory)) || path.sep;
  return `[${label}] ${match[4]}`;
}

/** Read structured arguments before any diagnostic-log truncation. Never use result text as the object. */
export function toolActivityObject(toolName: string, args: unknown, cwd: string): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const fields = args as Record<string, unknown>;
  const get = (...keys: string[]) => keys.map((key) => fields[key])
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  const fileTools = ["read", "write", "edit", "ls", "feishu_file_send", "feishu_image_send"];
  if (fileTools.includes(toolName)) {
    const file = get("path", "filePath", "file_path");
    return file ? activityPath(file, cwd) : undefined;
  }
  if (toolName === "grep" || toolName === "find") {
    const query = get("pattern", "query");
    const location = get("path");
    return [query, location ? activityPath(location, cwd) : undefined].filter(Boolean).join(" · ") || undefined;
  }
  const command = get("command");
  if (toolName === "bash" && command) return toolCommandObject(command, cwd);
  return get("command", "query", "url", "document_url", "title", "name", "action");
}

export function toolActivityError(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const record = result as Record<string, unknown>;
  if (!Array.isArray(record.content)) return undefined;
  const text = record.content
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text as string).join("\n");
  return text.trim() ? compact(text, 600) : undefined;
}

export function selectToolActivities(calls: readonly ToolCallState[], limit: number) {
  const important = calls.filter((call) => call.status !== "done");
  const completed = calls.filter((call) => call.status === "done");
  const slots = Math.max(0, limit - important.length);
  const selected = new Set([...important, ...(slots ? completed.slice(-slots) : [])]);
  return {
    visible: calls.filter((call) => selected.has(call)),
    hidden: calls.length - selected.size,
    counts: {
      done: completed.length,
      running: calls.filter((call) => call.status === "running").length,
      error: calls.filter((call) => call.status === "error").length,
      interrupted: calls.filter((call) => call.status === "interrupted").length,
    },
  };
}

function plainText(value: string): string {
  return value.replace(/([\\`*_\[\]<>])/g, "\\$1");
}

export function formatToolCallsSection(
  toolCallMap: ReadonlyMap<string, ToolCallState>,
  displayMode: ToolCallsDisplayMode,
  visibleCount: number,
): string {
  if (displayMode === "off" || toolCallMap.size === 0) return "";
  const { visible } = selectToolActivities([...toolCallMap.values()], visibleCount);
  const lines: string[] = [];
  for (const call of visible) {
    const marker = { running: "◌", done: "✓", error: "✕", interrupted: "−" }[call.status];
    const label = displayMode === "name" ? call.toolName : labels[call.toolName] ?? call.toolName;
    const object = displayMode === "name" ? undefined : call.object;
    const limit = displayMode === "focus" ? 100 : 240;
    const isFile = ["read", "write", "edit", "ls", "feishu_file_send", "feishu_image_send"].includes(call.toolName);
    const summary = object ? (isFile ? compactActivityPath(object, limit) : compact(object, limit)) : "";
    const detail = summary ? ` ${plainText(summary)}` : "";
    lines.push(`${marker} ${label}${detail}`);
    if (call.status === "error" && call.resultSummary) {
      lines.push(`  ↳ ${plainText(compact(call.resultSummary, 240))}`);
    }
  }
  return `---\n\n**工具调用**\n\n${lines.join("\n")}`;
}
