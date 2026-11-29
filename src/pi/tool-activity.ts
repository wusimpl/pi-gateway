import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import type { ToolCallsDisplayMode } from "../types.js";

export interface ToolCallState {
  toolCallId: string;
  toolName: string;
  status: "running" | "done" | "error" | "interrupted";
  startedAt?: number;
  /** 工具自身能确定动作语义时使用（目前仅 bash）。 */
  verb?: string;
  argsSummary?: string;
  resultSummary?: string;
  object?: string;
}

const labels: Record<string, string> = {
  bash: "执行", read: "读取", write: "写入", edit: "修改", grep: "搜索文本",
  find: "查找文件", ls: "查看目录", web_search: "搜索网页", exa_search: "搜索资料",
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
  const home = os.homedir();
  if (value === home) return "~";
  if (value.startsWith(`${home}${path.sep}`)) return `~${value.slice(home.length)}`;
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
const BASH_NOISE = /^(?:echo|true|false|:|unset|export|cd)(?:\s|$)/;
const REDIRECTION = /\s*(?:[12]?>>?\s*\/dev\/null|&>\s*\/dev\/null|[12]?>&[12]|&>)/g;

const FLAGS_WITH_VALUE: Record<string, readonly string[]> = {
  ls: ["-I", "-w", "--block-size", "--format", "--time-style", "--color", "--quoting-style", "--ignore", "--hide"],
  eza: ["-I", "--ignore-glob", "--color", "--sort", "--time-style", "--time"],
  exa: ["-I", "--ignore-glob", "--color", "--sort", "--time-style", "--time"],
  tree: ["-L", "-P", "-I", "--charset", "--filelimit", "--sort"],
  du: ["-d", "--max-depth", "-B", "--block-size", "--exclude"],
  head: ["-n", "-c", "--lines", "--bytes"],
  tail: ["-n", "-c", "--lines", "--bytes", "-s", "--pid"],
  grep: ["-e", "-m", "-A", "-B", "-C", "--include", "--exclude", "--exclude-dir", "--max-count", "--context", "--color"],
  rg: ["-g", "--glob", "-t", "--type", "-T", "--type-not", "-m", "--max-count", "-A", "-B", "-C", "--context", "-e", "--regexp", "--max-depth"],
  ag: ["-G", "-g", "--depth", "-A", "-B", "-C"],
  ack: ["-A", "-B", "-C", "--type", "--ignore-dir"],
};

const LIST_COMMANDS = new Set(["ls", "eza", "exa", "tree", "du"]);
const READ_COMMANDS = new Set(["cat", "bat", "less", "more", "head", "tail"]);
const SEARCH_COMMANDS = new Set(["grep", "egrep", "fgrep", "rg", "rga", "ag", "ack"]);

type BashVerb = "查看" | "读取" | "搜索" | "运行";

function splitShellCommands(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let depth = 0;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (escaped) { current += char; escaped = false; continue; }
    if (char === "\\") { current += char; escaped = true; continue; }
    if (quote) { current += char; if (char === quote) quote = null; continue; }
    if (char === "'" || char === '"') { quote = char; current += char; continue; }
    if (char === "(" || char === "{") depth += 1;
    if (char === ")" || char === "}") depth = Math.max(0, depth - 1);
    if (depth === 0) {
      const pair = command.slice(index, index + 2);
      if (pair === "&&" || pair === "||") { parts.push(current); current = ""; index += 1; continue; }
      if (char === ";" || char === "\n") { parts.push(current); current = ""; continue; }
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** 管道只保留生产端；head/tail 之类的消费端不是动作本身。 */
function firstPipelineStage(segment: string): string {
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === "|") return segment.slice(0, index);
  }
  return segment;
}

function cleanSegment(segment: string): string {
  let text = segment.trim();
  for (;;) {
    const assignment = text.match(/^[A-Za-z_][A-Za-z0-9_]*=[^\s]*\s+([\s\S]+)$/);
    if (!assignment) break;
    text = assignment[1].trim();
  }
  return text.replace(REDIRECTION, " ").replace(/\s+/g, " ").trim();
}

function shellWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (const char of text) {
    if (escaped) { current += char; escaped = false; continue; }
    if (char === "\\") { current += char; escaped = true; continue; }
    if (quote) { current += char; if (char === quote) quote = null; continue; }
    if (char === "'" || char === '"') { quote = char; current += char; continue; }
    if (/\s/.test(char)) { if (current) { words.push(current); current = ""; } continue; }
    current += char;
  }
  if (current) words.push(current);
  return words;
}

function unquote(word: string): string {
  return word.replace(/^(['"])([\s\S]*)\1$/, "$2");
}

function operands(words: readonly string[], flagsWithValues: readonly string[]): string[] {
  const values: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === "--") { values.push(...words.slice(index + 1)); break; }
    if (word.startsWith("-") && word !== "-") {
      if (flagsWithValues.includes(word)) index += 1;
      continue;
    }
    values.push(word);
  }
  return values;
}

function classifyBash(segment: string): { verb: BashVerb; detail: string } {
  const words = shellWords(segment);
  const head = unquote(words[0] ?? "");
  const args = words.slice(1);
  if (LIST_COMMANDS.has(head)) {
    const [target] = operands(args, FLAGS_WITH_VALUE[head] ?? []);
    return { verb: "查看", detail: target ?? "" };
  }
  if (READ_COMMANDS.has(head)) {
    const [target] = operands(args, FLAGS_WITH_VALUE[head] ?? []);
    return { verb: "读取", detail: target ?? "" };
  }
  if (head === "sed") {
    const silent = args.some((word) => /^-[A-Za-z]*n[A-Za-z]*$/.test(word));
    const [script, target] = operands(args, []);
    if (silent && target && /^\d*(?:,\d*)?p$/.test(unquote(script ?? ""))) {
      return { verb: "读取", detail: target };
    }
    return { verb: "运行", detail: segment };
  }
  if (SEARCH_COMMANDS.has(head)) {
    const values = operands(args, FLAGS_WITH_VALUE[head] ?? []);
    if (head === "rg" && args.includes("--files")) {
      return { verb: "查看", detail: values[0] ?? "" };
    }
    return { verb: "搜索", detail: values.slice(0, 2).filter(Boolean).join(" · ") };
  }
  if (head === "git") {
    const subcommand = unquote(args[0] ?? "");
    if (subcommand === "grep") {
      const values = operands(args.slice(1), FLAGS_WITH_VALUE.grep);
      return { verb: "搜索", detail: values.slice(0, 2).filter(Boolean).join(" · ") };
    }
    if (subcommand === "ls-files") {
      const [target] = operands(args.slice(1), ["--exclude", "--exclude-from", "--pathspec-from-file"]);
      return { verb: "查看", detail: target ?? "" };
    }
  }
  return { verb: "运行", detail: segment };
}

function trimLongQuotes(text: string): string {
  return text.replace(/(['"])([^'"]{48,})\1/g, (_, quote: string, body: string) => `${quote}${body.slice(0, 32)}…${quote}`);
}

export interface BashDisplay {
  verb: BashVerb;
  object: string;
}

/** 一条 bash 调用只展示第一个有效动作，其余用 +N 计数。 */
export function toolBashDisplay(command: string, cwd: string): BashDisplay {
  const prefixed = toolCommandObject(command, cwd);
  const scoped = prefixed.match(/^\[([^\]\n]+)\]\s([\s\S]*)$/);
  const scope = scoped?.[1];
  const body = scoped?.[2] ?? prefixed;
  const newline = body.indexOf("\n");
  const source = body.includes("<<") && newline >= 0 ? body.slice(0, newline) : body;

  const actions: { verb: BashVerb; detail: string }[] = [];
  for (const part of splitShellCommands(source)) {
    const segment = cleanSegment(firstPipelineStage(part));
    if (!segment || BASH_NOISE.test(segment)) continue;
    actions.push(classifyBash(segment));
  }

  const first = actions[0];
  if (!first) {
    return { verb: "运行", object: compact(body, 200) };
  }
  const prefix = scope ? `[${scope}] ` : "";
  const detail = trimLongQuotes(first.detail);
  const object = detail ? `${prefix}${detail}` : prefix.trimEnd();
  return { verb: first.verb, object: actions.length > 1 ? `${object} +${actions.length - 1}` : object };
}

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

/** 只解析已知的文件错误格式；未知诊断原样保留，避免误删查询词或异常类型。 */
export function toolActivityErrorReason(text: string, toolName: string): string {
  let reason = text.trim();
  let exitCode: string | undefined;
  if (toolName === "bash") {
    const status = reason.match(/(?:^|\s+)Command exited with code (\d+)\s*$/);
    if (status) {
      exitCode = status[1];
      reason = reason.slice(0, status.index).trim();
    }
  }

  // Node 文件工具：ENOENT: <原因>, access/open/scandir '<任意路径>'。
  const nodeError = reason.match(/^(?:ENOENT|EACCES|EPERM|ENOTDIR|EISDIR|EROFS|ENAMETOOLONG|ELOOP|ENOTEMPTY): (.+?), (?:open|access|scandir|stat|lstat|read|write|mkdir|unlink|rmdir|realpath|rename|copyfile) ['"][\s\S]+['"]$/);
  // ls/cat/grep 等终端工具：<命令>: <任意路径>: <标准原因>。
  const shellError = toolName === "bash"
    ? reason.match(/^[^\r\n]+:\s+(No such file or directory|Permission denied|Not a directory|Is a directory|Read-only file system|Operation not permitted|Too many levels of symbolic links|File name too long|Directory not empty)\s*$/i)
    : null;
  const pathError = reason.match(/^(Path not found|Not a directory): [^\r\n]+$/);
  const editError = toolName === "edit"
    ? reason.match(/^Could not edit file: [^\r\n]+?\.\s+([^\r\n]+)$/)
    : null;
  reason = nodeError?.[1] ?? shellError?.[1] ?? pathError?.[1] ?? editError?.[1] ?? reason;

  // 有具体原因时，通用 exit 1 不再重复提示失败；其他退出码仍保留。
  if (exitCode && (!reason || exitCode !== "1")) {
    reason = [reason, `(exit ${exitCode})`].filter(Boolean).join(" ");
  }
  return reason;
}

export interface ToolCallsPanel {
  /** 折叠态标题（一句话显示总调用次数） */
  title: string;
  /** 展开后展示的工具调用明细 Markdown */
  content: string;
  /** 回退纯文本时使用的完整段落 */
  fallbackText: string;
}

function buildToolCallLines(
  toolCallMap: ReadonlyMap<string, ToolCallState>,
  displayMode: ToolCallsDisplayMode,
  visibleCount: number,
  highlightErrors: boolean = false,
): { lines: string[]; hidden: number } {
  const { visible, hidden } = selectToolActivities([...toolCallMap.values()], visibleCount);
  const lines: string[] = [];
  for (const call of visible) {
    const marker = { running: "◌", done: "✓", error: "✕", interrupted: "−" }[call.status];
    const label = displayMode === "name"
      ? call.toolName
      : (call.toolName === "bash" ? call.verb : undefined) ?? labels[call.toolName] ?? call.toolName;
    const object = displayMode === "name" ? undefined : call.object;
    const limit = displayMode === "focus" ? 70 : 120;
    const isFile = ["read", "write", "edit", "ls", "feishu_file_send", "feishu_image_send"].includes(call.toolName);
    const summary = object ? (isFile ? compactActivityPath(object, limit) : compact(object, limit)) : "";
    const detail = summary ? ` ${plainText(summary)}` : "";
    const elapsed = call.status === "running" && call.startedAt !== undefined
      ? formatRunningElapsed(Date.now() - call.startedAt)
      : "";
    const mainLine = `${marker} ${label}${detail}${elapsed}`;
    const isError = call.status === "error";
    lines.push(highlightErrors && isError ? `<font color='red'>${mainLine}</font>` : mainLine);
    if (isError && call.resultSummary) {
      const errorSummary = toolActivityErrorReason(call.resultSummary, call.toolName);
      if (errorSummary) {
        const errorLine = `  ↳ ${plainText(compact(errorSummary, 240))}`;
        lines.push(highlightErrors ? `<font color='red'>${errorLine}</font>` : errorLine);
      }
    }
  }
  return { lines, hidden };
}

export function formatToolCallsSection(
  toolCallMap: ReadonlyMap<string, ToolCallState>,
  displayMode: ToolCallsDisplayMode,
  visibleCount: number,
): string {
  if (displayMode === "off" || toolCallMap.size === 0) return "";
  const { lines } = buildToolCallLines(toolCallMap, displayMode, visibleCount, true);
  return `---\n\n**工具调用**\n\n${lines.join("\n")}`;
}

/** 构造飞书卡片 2.0 折叠面板所需的工具调用数据。 */
export function formatToolCallsPanel(
  toolCallMap: ReadonlyMap<string, ToolCallState>,
  displayMode: ToolCallsDisplayMode,
  visibleCount: number,
): ToolCallsPanel | undefined {
  if (displayMode === "off" || toolCallMap.size === 0) return undefined;
  const { lines, hidden } = buildToolCallLines(toolCallMap, displayMode, visibleCount, true);
  const { lines: plainLines } = buildToolCallLines(toolCallMap, displayMode, visibleCount, false);
  const contentLines = hidden > 0
    ? [`<font color='grey'>已省略更早的 ${hidden} 次调用</font>`, ...lines]
    : lines;
  return {
    title: `共调用 ${toolCallMap.size} 次工具`,
    content: contentLines.join("\n"),
    fallbackText: `---\n\n**工具调用（共 ${toolCallMap.size} 次）**\n\n${plainLines.join("\n")}`,
  };
}

function formatRunningElapsed(elapsedMs: number): string {
  if (elapsedMs < 15_000) return "";
  const seconds = Math.floor(elapsedMs / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `（已运行 ${minutes ? `${minutes}m ${remainder}s` : `${seconds}s`}）`;
}
