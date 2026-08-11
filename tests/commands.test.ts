import { describe, expect, it } from "vitest";
import { handleBridgeCommand, parseBridgeCommand } from "../src/app/commands.js";

describe("parseBridgeCommand", () => {
  it("should parse /new", () => {
    expect(parseBridgeCommand("/new")).toEqual({ name: "new", args: "" });
  });

  it("should parse /reset", () => {
    expect(parseBridgeCommand("/reset")).toEqual({ name: "reset", args: "" });
  });

  it("should parse /status", () => {
    expect(parseBridgeCommand("/status")).toEqual({ name: "status", args: "" });
  });

  it("should parse /context", () => {
    expect(parseBridgeCommand("/context")).toEqual({ name: "context", args: "" });
  });

  it("should parse /skills", () => {
    expect(parseBridgeCommand("/skills")).toEqual({ name: "skills", args: "" });
  });

  it("should parse /model with args", () => {
    expect(parseBridgeCommand("/model openai/gpt-4o")).toEqual({
      name: "model",
      args: "openai/gpt-4o",
    });
  });

  it("should parse /model with provider filter", () => {
    expect(parseBridgeCommand("/model zen2api")).toEqual({
      name: "model",
      args: "zen2api",
    });
  });

  it("should parse /route with args", () => {
    expect(parseBridgeCommand("/route on")).toEqual({
      name: "route",
      args: "on",
    });
  });

  it("should parse /sessions", () => {
    expect(parseBridgeCommand("/sessions")).toEqual({
      name: "sessions",
      args: "",
    });
  });

  it("should parse /skillstat with args", () => {
    expect(parseBridgeCommand("/skillstat -n 2")).toEqual({
      name: "skillstat",
      args: "-n 2",
    });
  });

  it("should parse /resume with args", () => {
    expect(parseBridgeCommand("/resume abc123")).toEqual({
      name: "resume",
      args: "abc123",
    });
  });

  it("should parse /tools with args", () => {
    expect(parseBridgeCommand("/tools on read grep")).toEqual({
      name: "tools",
      args: "on read grep",
    });
  });

  it("should parse /toolcalls with args", () => {
    expect(parseBridgeCommand("/toolcalls name")).toEqual({
      name: "toolcalls",
      args: "name",
    });
  });

  it("should parse /skill-folder with args", () => {
    expect(parseBridgeCommand("/skill-folder off")).toEqual({
      name: "skill-folder",
      args: "off",
    });
  });

  it("should parse /stop", () => {
    expect(parseBridgeCommand("/stop")).toEqual({
      name: "stop",
      args: "",
    });
  });

  it("should parse /next with args", () => {
    expect(parseBridgeCommand("/next after this")).toEqual({
      name: "next",
      args: "after this",
    });
  });

  it("should parse /restart", () => {
    expect(parseBridgeCommand("/restart")).toEqual({
      name: "restart",
      args: "",
    });
  });

  it("should parse /cron with args", () => {
    expect(parseBridgeCommand("/cron list")).toEqual({
      name: "cron",
      args: "list",
    });
  });

  it("should parse /stt with args", () => {
    expect(parseBridgeCommand("/stt provider sensevoice")).toEqual({
      name: "stt",
      args: "provider sensevoice",
    });
  });

  it("should parse /stream with args", () => {
    expect(parseBridgeCommand("/stream on")).toEqual({
      name: "stream",
      args: "on",
    });
  });

  it("should parse /reaction with args", () => {
    expect(parseBridgeCommand("/reaction off")).toEqual({
      name: "reaction",
      args: "off",
    });
  });

  it("should parse /group with args", () => {
    expect(parseBridgeCommand("/group mode keyword")).toEqual({
      name: "group",
      args: "mode keyword",
    });
  });

  it("should return null for plain text", () => {
    expect(parseBridgeCommand("hello")).toBeNull();
  });

  it("should return null for unknown command", () => {
    expect(parseBridgeCommand("/unknown")).toBeNull();
  });

  it("should return null for removed /models command", () => {
    expect(parseBridgeCommand("/models zen2api")).toBeNull();
  });

  it("should trim whitespace", () => {
    expect(parseBridgeCommand("  /new  ")).toEqual({ name: "new", args: "" });
  });

  it("should not match partial text like /newday", () => {
    expect(parseBridgeCommand("/newday")).toBeNull();
  });
});

describe("handleBridgeCommand data formatting", () => {
  it("技能路径只保留目录", () => {
    const result = handleBridgeCommand("skills", {
      skills: [{
        filePath: "/Users/williamsandy/.pi/agent/skills/feishu-docs/SKILL.md",
        scope: "user",
      }],
    });

    expect(result).toContain("~/.pi/agent/skills/feishu-docs");
    expect(result).not.toContain("SKILL.md");
  });

  it("会话标题中的表格分隔符会被转义", () => {
    const result = handleBridgeCommand("sessions", {
      sessionsPage: 1,
      sessionsTotalPages: 1,
      sessionsTotalCount: 1,
      sessions: [{
        order: 1,
        sessionId: "session_001",
        isActive: false,
        firstMessage: "hello | world",
        messageCount: 3,
        updatedAt: "2026-04-16T11:48:00.000Z",
      }],
    } as any);

    expect(result).toContain("hello \\| world");
  });
});
