import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { formatUnsupportedSlashCommand, handleBridgeCommand, parseBridgeCommand } from "../src/app/commands.js";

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

describe("handleBridgeCommand", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-16T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("`/new` 应带上当前模型", () => {
    expect(
      handleBridgeCommand("new", {
        currentModel: "rightcodes/gpt-5.4-high",
      }),
    ).toBe("✅ 已创建新会话\n🤖 当前模型: rightcodes/gpt-5.4-high");
  });

  it("模型拿不到时，`/new` 仍返回原文案", () => {
    expect(handleBridgeCommand("new", {})).toBe("✅ 已创建新会话");
  });

  it("`/skills` 只显示到技能目录", () => {
    expect(
      handleBridgeCommand("skills", {
        skills: [
          {
            filePath: "/Users/williamsandy/.pi/agent/skills/feishu-docs/SKILL.md",
            scope: "user",
          },
          {
            filePath: "/Users/williamsandy/code/pi-gateway/.agents/skills/local/SKILL.md",
            scope: "project",
          },
        ],
      }),
    ).toBe(
      "[Skills]\n" +
        "  user\n" +
        "    ~/.pi/agent/skills/feishu-docs\n" +
        "  project\n" +
        "    ~/code/pi-gateway/.agents/skills/local",
    );
  });

  it("`/restart` 应返回重启提示", () => {
    expect(handleBridgeCommand("restart", {})).toBe("🔄 正在重启网关...");
  });

  it("`/model` 应显示三类模型配置", () => {
    expect(
      handleBridgeCommand("model", {
        currentModel: "cpa/heavy",
        availableModels: [
          { order: 1, id: "router", label: "cpa/router", name: "router" },
          { order: 2, id: "heavy", label: "cpa/heavy", name: "heavy" },
        ],
        availableModelCount: 3,
        modelRouting: {
          enabled: true,
          routerModel: { provider: "cpa", id: "router" },
          lightModel: { provider: "zen", id: "light" },
          heavyModel: { provider: "cpa", id: "heavy" },
        },
      }),
    ).toContain("router: cpa/router");
  });

  it("`/model <provider>` 应显示筛选后的可用模型", () => {
    expect(
      handleBridgeCommand({ name: "model", args: "zen2api" }, {
        currentModel: "cpa/heavy",
        requestedProvider: "zen2api",
        availableModels: [
          { order: 3, id: "light", label: "zen2api/light", name: "light" },
        ],
        modelRouting: {
          enabled: false,
          heavyModel: { provider: "cpa", id: "heavy" },
        },
      }),
    ).toContain("zen2api/light");
  });

  it("`/route on` 应返回路由开关状态", () => {
    expect(
      handleBridgeCommand({ name: "route", args: "on" }, {
        routeEnabled: true,
        currentModel: "cpa/heavy",
        modelRouting: {
          enabled: true,
          routerModel: { provider: "cpa", id: "router" },
          lightModel: { provider: "zen", id: "light" },
          heavyModel: { provider: "cpa", id: "heavy" },
        },
      }),
    ).toContain("✅ 模型路由已开启");
  });

  it("`/next` 没有正文时应返回用法", () => {
    expect(handleBridgeCommand("next", {})).toBe("用法：/next <要排到当前任务后处理的内容>");
  });

  it("`/toolcalls` 应返回当前展示模式", () => {
    expect(handleBridgeCommand("toolcalls", { toolCallsDisplayMode: "name" })).toBe(
      "🛠️ 工具调用展示\n" +
        "当前模式：只显示工具名\n" +
        "显示数量：最近 5 次调用\n" +
        "\n" +
        "关闭：/toolcalls off\n" +
        "只显示工具名：/toolcalls name\n" +
        "聚焦展示：/toolcalls focus\n" +
        "显示详情：/toolcalls full\n" +
        "显示数量：/toolcalls count <1-20>",
    );
  });

  it("`/skill-folder` 应返回当前目录开关", () => {
    expect(handleBridgeCommand("skill-folder", { globalAgentsSkillsEnabled: false })).toBe(
      "📁 ~/.agents/skills 目录：已关闭\n" +
        "\n" +
        "开启：/skill-folder on\n" +
        "关闭：/skill-folder off\n" +
        "修改后新会话生效。",
    );
  });

  it("`/skill-folder on` 应提示新会话生效", () => {
    expect(
      handleBridgeCommand({ name: "skill-folder", args: "on" }, {
        globalAgentsSkillsEnabled: true,
      }),
    ).toBe("✅ 已开启 ~/.agents/skills 目录\n新会话生效。");
  });

  it("`/sessions` 应返回最近会话列表", () => {
    expect(
      handleBridgeCommand("sessions", {
        sessionsPage: 1,
        sessionsTotalPages: 2,
        sessionsTotalCount: 22,
        sessions: [
          {
            order: 1,
            sessionId: "session_003",
            isActive: true,
            firstMessage: "这个项目",
            messageCount: 2,
            updatedAt: "2026-04-16T11:48:00.000Z",
          },
          {
            order: 2,
            sessionId: "session_002",
            isActive: false,
            firstMessage: "hello!",
            messageCount: 14,
            updatedAt: "2026-04-14T12:00:00.000Z",
          },
        ],
      } as any),
    ).toBe(
      "📚 最近会话（第 1/2 页，共 22 个）\n" +
        "用 /resume <序号> 切换。翻页：/sessions -n <页码>。\n" +
        "\n" +
        "| 序号 | 会话 | 消息 | 时间 |\n" +
        "| --- | --- | --- | --- |\n" +
        "| 1 | 这个项目 | 2 | 12m |\n" +
        "| 2 | hello! | 14 | 2d |",
    );
  });

  it("`/sessions` 标题里的竖线应转义，避免把表格切坏", () => {
    expect(
      handleBridgeCommand("sessions", {
        sessionsPage: 1,
        sessionsTotalPages: 1,
        sessionsTotalCount: 1,
        sessions: [
          {
            order: 1,
            sessionId: "session_001",
            isActive: false,
            firstMessage: "hello | world",
            messageCount: 3,
            updatedAt: "2026-04-16T11:48:00.000Z",
          },
        ],
      } as any),
    ).toContain("| 1 | hello \\| world | 3 | 12m |");
  });

  it("`/skillstat` 应返回 skill 使用统计", () => {
    expect(
      handleBridgeCommand("skillstat", {
        skillUsagePage: 1,
        skillUsageTotalPages: 1,
        skillUsageTotalCount: 1,
        skillUsage: [
          {
            name: "pdf2md",
            count: 3,
            lastUsedAt: "2026-04-16T11:48:00.000Z",
          },
        ],
      } as any),
    ).toBe(
      "📊 Skill 使用统计（第 1/1 页，共 1 个）\n" +
        "翻页：/skillstat -n <页码>。清空：/skillstat reset。\n" +
        "\n" +
        "| 序号 | Skill | 次数 | 最近使用 |\n" +
        "| --- | --- | --- | --- |\n" +
        "| 1 | pdf2md | 3 | 12m |",
    );
  });

  it("`/resume` 应返回切换后的会话", () => {
    expect(
      handleBridgeCommand("resume", {
        sessionId: "session_002",
        currentModel: "rightcodes/gpt-5.4-high",
      }),
    ).toBe("✅ 已切换到会话: session_002\n🤖 当前模型: rightcodes/gpt-5.4-high");
  });

  it("`/tools` 应返回当前 tool 状态", () => {
    expect(
      handleBridgeCommand("tools", {
        tools: [
          { name: "read", enabled: true },
          { name: "bash", enabled: true },
          { name: "edit", enabled: false },
        ],
      } as any),
    ).toBe(
      "🧰 当前 tools（2/3 已启用）\n" +
        "| 工具 | 工具 |\n" +
        "| --- | --- |\n" +
        "| ✅ read | ❌ edit |\n" +
        "| ✅ bash |  |\n" +
        "\n" +
        "查看：/tools\n" +
        "启用：/tools on <tool...>\n" +
        "禁用：/tools off <tool...>\n" +
        "设为指定集合：/tools set <tool...>\n" +
        "恢复默认：/tools reset",
    );
  });

  it("未知斜杠命令应返回不支持提示", () => {
    expect(formatUnsupportedSlashCommand("/compact now")).toContain("暂不支持命令：/compact");
    expect(formatUnsupportedSlashCommand("/compact now")).toContain("/commands");
    expect(formatUnsupportedSlashCommand("/compact now")).toContain("/new");
    expect(formatUnsupportedSlashCommand("/compact now")).not.toContain("/models");
  });
});
