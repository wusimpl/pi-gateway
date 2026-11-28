import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { marked } from "marked";
import { createReadTool, createWriteTool, createBashTool, createGrepTool, createLsTool } from "@mariozechner/pi-coding-agent";
import { activityPath, compactActivityPath, toolCommandObject, formatToolCallsSection, selectToolActivities, toolActivityError, toolActivityObject, toolBashDisplay, toolActivityErrorReason, type ToolCallState } from "./tool-activity.js";

function call(id: string, status: ToolCallState["status"]): ToolCallState {
  return { toolCallId: id, toolName: "bash", status };
}

describe("tool activity data", () => {
  it("renders a separator and title followed by compact plain activity lines", () => {
    const calls = new Map([
      ["1", { ...call("1", "done"), object: "/work/a_file.ts" }],
      ["2", { ...call("2", "done"), object: "printf `date` && echo **value** <tag>" }],
      ["3", { ...call("3", "error"), resultSummary: "failure in `command`" }],
    ]);
    const output = formatToolCallsSection(calls, "full", 3);
    const tokens = marked.lexer(output);
    expect(tokens.filter((token) => token.type !== "space").map((token) => token.type))
      .toEqual(["hr", "paragraph", "paragraph"]);
    const activities = tokens.at(-1)!;
    expect(activities.raw.trim().split("\n")).toHaveLength(4);
    const paragraph = activities as { tokens?: { type: string }[] };
    expect(paragraph.tokens?.every((token) => ["text", "escape"].includes(token.type))).toBe(true);
    expect(formatToolCallsSection(calls, "off", 3)).toHaveLength(0);
    expect(formatToolCallsSection(new Map(), "full", 3)).toHaveLength(0);
  });

  it("keeps running, failed and interrupted activities even beyond the display budget", () => {
    const calls = [call("failed", "error"), call("running", "running"), call("stopped", "interrupted"), call("done", "done")];
    const selection = selectToolActivities(calls, 1);
    expect(selection.visible.map((item) => item.toolCallId)).toEqual(["failed", "running", "stopped"]);
    expect(selection.hidden).toBe(1);
    expect(selection.counts).toEqual({ done: 1, running: 1, error: 1, interrupted: 1 });
  });

  it("fills remaining slots with recent completions while preserving execution order", () => {
    const calls = [call("old", "done"), call("failed", "error"), call("recent", "done"), call("latest", "done")];
    expect(selectToolActivities(calls, 3).visible.map((item) => item.toolCallId))
      .toEqual(["failed", "recent", "latest"]);
  });

  it("relativizes only paths within the session cwd", () => {
    expect(activityPath("/work/project/src/test.ts", "/work/project")).toBe("src/test.ts");
    expect(activityPath("/work/project-other/test.ts", "/work/project")).toBe("/work/project-other/test.ts");
    expect(activityPath("/work/project", "/work/project")).toBe(".");
    expect(activityPath("../outside.ts", "/work/project")).toBe("../outside.ts");
  });

  it("retains structured objects without early truncation or result substitution", () => {
    const file = `/work/project/${"directory/".repeat(20)}test.ts`;
    expect(toolActivityObject("write", { path: file, content: "private content" }, "/work/project"))
      .toBe(path.relative("/work/project", file));
    const command = "cd '/work/a b' && npm test && npm run build";
    expect(toolActivityObject("bash", { command }, "/work/project")).toBe("[a b] npm test && npm run build");
    expect(toolActivityObject("unknown", { content: "private content", token: "secret" }, "/work/project"))
      .toBeUndefined();
    expect(toolActivityObject("read", null, "/work/project")).toBeUndefined();
  });

  it("shortens external repository paths without guessing unrelated directory boundaries", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "pi-path-"));
    try {
      const repo = path.join(root, "project");
      await mkdir(path.join(repo, ".git"), { recursive: true });
      expect(activityPath(path.join(repo, "src", "file.ts"), path.join(root, "workspace")))
        .toBe(path.join("project", "src", "file.ts"));
      const outside = path.join(root, "other", "file.ts");
      expect(activityPath(outside, path.join(root, "workspace"))).toBe(outside);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves path identity at both ends when clipping deep paths", () => {
    const file = `project/${"nested/".repeat(30)}tool-activity.test.ts`;
    const clipped = compactActivityPath(file, 50);
    expect(clipped.length).toBeLessThanOrEqual(50);
    expect(clipped.startsWith("project/")).toBe(true);
    expect(clipped.endsWith("/tool-activity.test.ts")).toBe(true);
    const longName = compactActivityPath(`project/${"a".repeat(300)}.ts`, 50);
    expect(longName.length).toBeLessThanOrEqual(50);
    expect(longName.endsWith(".ts")).toBe(true);
    expect(compactActivityPath("src/file.ts", 50)).toBe("src/file.ts");
  });

  it("extracts only literal leading cd and preserves all remaining command text", () => {
    expect(toolCommandObject("cd /work/project && npm test && npm run build", "/work"))
      .toBe("[project] npm test && npm run build");
    expect(toolCommandObject('cd "../a b" && git status', "/work/project"))
      .toBe("[a b] git status");
    for (const command of [
      "cd $HOME && pwd", 'cd "$HOME/project" && pwd', "cd $(pwd) && ls",
      "cd ~/project && ls", "cd - && pwd", "cd -- /work && ls", "cd /work; ls",
      "cd /work\\ project && ls", "cd /work\n&& ls", "echo hi && cd /work && ls",
    ]) expect(toolCommandObject(command, "/work/project")).toBe(command);
  });

  it("keeps search query and scope together", () => {
    expect(toolActivityObject("grep", { pattern: "ToolCall", path: "/work/project/src" }, "/work/project"))
      .toBe("ToolCall · src");
  });

  it("summarizes bash as one action with a semantic verb", () => {
    expect(toolBashDisplay("ls -la src", "/work/project")).toEqual({ verb: "查看", object: "src" });
    expect(toolBashDisplay("cat src/a.ts", "/work/project")).toEqual({ verb: "读取", object: "src/a.ts" });
    expect(toolBashDisplay("sed -n '1,20p' src/a.ts", "/work/project"))
      .toEqual({ verb: "读取", object: "src/a.ts" });
    expect(toolBashDisplay("grep -n -A3 'foo' src", "/work/project"))
      .toEqual({ verb: "搜索", object: "'foo' · src" });
    expect(toolBashDisplay("git grep TODO src", "/work/project"))
      .toEqual({ verb: "搜索", object: "TODO · src" });
    expect(toolBashDisplay("npm run build", "/work/project"))
      .toEqual({ verb: "运行", object: "npm run build" });
  });

  it("drops setup noise, pipeline plumbing and counts remaining actions", () => {
    expect(toolBashDisplay("export PATH=x; unset y; ls src | head -5; echo ok; npm test", "/work"))
      .toEqual({ verb: "查看", object: "src +1" });
    expect(toolBashDisplay("grep foo src 2>/dev/null | head -20", "/work"))
      .toEqual({ verb: "搜索", object: "foo · src" });
    expect(toolBashDisplay("codex --version && codex exec --help", "/work"))
      .toEqual({ verb: "运行", object: "codex --version +1" });
  });

  it("keeps the cd scope label and never joins two actions onto one line", () => {
    expect(toolBashDisplay("cd /tmp/x && npm test && npm run build", "/work"))
      .toEqual({ verb: "运行", object: "[x] npm test +1" });
  });

  it("clips long quoted payloads and heredoc bodies", () => {
    const payload = "x".repeat(200);
    const command = toolBashDisplay(`codex exec "${payload}"`, "/work");
    expect(command.object.length).toBeLessThan(80);
    expect(command.object.includes("…")).toBe(true);
    expect(toolBashDisplay("python3 - <<'EOF'\nprint(1)\nEOF", "/work"))
      .toEqual({ verb: "运行", object: "python3 - <<'EOF'" });
  });

  it("shortens home directory paths", () => {
    const home = os.homedir();
    expect(activityPath(path.join(home, "notes", "a.md"), "/work"))
      .toBe(path.join("~", "notes", "a.md"));
  });

  it("extracts reasons from actual failed file and shell tools, independent of display paths", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "pi-error-"));
    try {
      // 空格、中文、引号与点号不能让路径再次漏入错误详情。
      const missing = path.join(cwd, "不存在 'a b.ts");
      const cases = [
        { name: "read", run: () => createReadTool(cwd).execute("read", { path: missing }) },
        { name: "grep", run: () => createGrepTool(cwd).execute("grep", { path: missing, pattern: "ROOT_CAUSE" }) },
        { name: "ls", run: () => createLsTool(cwd).execute("ls", { path: missing }) },
        ...["ls", "cat", "grep ROOT_CAUSE"].map((command) => ({
          name: "bash",
          run: () => createBashTool(cwd).execute("bash", { command: `${command} ${JSON.stringify(missing)}` }),
        })),
      ];
      for (const test of cases) {
        const error = await test.run().then(
          () => { throw new Error("Expected missing-path failure"); },
          (error: Error) => error,
        );
        const extracted = toolActivityError({ content: [{ type: "text", text: error.message }] })!;
        const reason = toolActivityErrorReason(extracted, test.name);
        expect(reason.length).toBeGreaterThan(0);
        expect(reason.length).toBeLessThan(extracted.length);
        expect(reason.includes(cwd)).toBe(false);
        expect(reason.includes(path.basename(missing))).toBe(false);
        expect(extracted.includes(reason.replace(/ \(exit \d+\)$/, ""))).toBe(true);
        const state: ToolCallState = {
          toolCallId: test.name, toolName: test.name, status: "error",
          object: activityPath(missing, cwd), resultSummary: extracted,
        };
        const rendered = formatToolCallsSection(new Map([[test.name, state]]), "full", 1);
        const detail = rendered.split("\n").find((line) => line.trimStart().startsWith("↳"))!;
        expect(detail.includes(cwd)).toBe(false);
        expect(detail.includes(path.basename(missing))).toBe(false);
        // 格式化只能改变展示，不改原始诊断。
        expect(state.resultSummary).toBe(extracted);
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("preserves unknown diagnostics and meaningful exit codes", () => {
    for (const text of [
      "TypeError: ROOT_CAUSE", "Offset 500 is beyond end of file (120 lines total)",
      "ROOT_CAUSE: query foo · src failed", "https://example.com: ROOT_CAUSE",
      "Command timed out after 2 seconds",
    ]) {
      expect(toolActivityErrorReason(text, "bash")).toBe(text);
      expect(toolActivityErrorReason(text, "read")).toBe(text);
    }
    const reason = toolActivityErrorReason("ROOT_CAUSE\n\nCommand exited with code 7", "bash");
    expect(reason.startsWith("ROOT_CAUSE")).toBe(true);
    expect(reason.endsWith("7)")).toBe(true);
    expect(toolActivityErrorReason("Command exited with code 1", "bash").length).toBeGreaterThan(0);
  });

  it("uses the beginning of an error rather than only its last output lines", () => {
    const result = { content: [{ type: "text", text: `ROOT_CAUSE\n${"stack frame\n".repeat(100)}` }] };
    const error = toolActivityError(result)!;
    expect(error.indexOf("ROOT_CAUSE")).toBe(0);
    expect(error.length).toBeLessThanOrEqual(600);
  });

  it("handles actual Pi file and terminal tool results without changing operation identity", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "pi-tool-activity-"));
    try {
      const args = { path: path.join(cwd, "example.txt"), content: "hello" };
      const identity = toolActivityObject("write", args, cwd);
      const written = await createWriteTool(cwd).execute("write", args);
      expect(written.content.length).toBeGreaterThan(0);
      expect(toolActivityObject("write", args, cwd)).toBe(identity);
      const read = await createReadTool(cwd).execute("read", { path: args.path });
      expect(read.content.some((item) => item.type === "text")).toBe(true);
      const failed = await createBashTool(cwd).execute("bash", { command: "printf 'ROOT_CAUSE\\n' >&2; exit 7" })
        .then(() => { throw new Error("Expected a nonzero exit"); }, (error: Error) => ({
          content: [{ type: "text", text: error.message }],
        }));
      expect(toolActivityError(failed)?.indexOf("ROOT_CAUSE")).toBe(0);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
