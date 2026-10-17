import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { marked } from "marked";
import { createReadTool, createWriteTool, createBashTool } from "@mariozechner/pi-coding-agent";
import { activityPath, compactActivityPath, toolCommandObject, formatToolCallsSection, selectToolActivities, toolActivityError, toolActivityObject, type ToolCallState } from "./tool-activity.js";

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
