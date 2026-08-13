import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_MEMORY_MARKDOWN,
  MEMORY_USER_TEXT_ENTRY_TYPE,
  collectMemoryConversation,
  collectMemoryChanges,
  createMemoryService,
  parseMemoryExtractionResult,
  validateMemoryMarkdown,
} from "../src/pi/memory.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-gateway-memory-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("memory conversation", () => {
  it("同一飞书消息重复进入处理链时只记录一次", () => {
    const entries: any[] = [];
    const session = {
      sessionManager: {
        getBranch: () => entries,
        appendCustomEntry: (customType: string, data: unknown) => {
          entries.push({ type: "custom", customType, data });
          return "entry_1";
        },
      },
    };
    const service = createMemoryService({ registry: {} as any });

    service.recordVisibleUserText(session, "长期偏好简洁回复", { openId: "ou_1" }, "om_1");
    service.recordVisibleUserText(session, "长期偏好简洁回复", { openId: "ou_1" }, "om_1");

    expect(service.countVisibleUserTextChars(session)).toBe("长期偏好简洁回复".length);
    expect(entries).toHaveLength(1);
  });

  it("只用网关记录的可见用户文本计算门槛", () => {
    const session = {
      sessionManager: {
        getBranch: () => [
          { type: "custom", customType: MEMORY_USER_TEXT_ENTRY_TYPE, data: { text: "a".repeat(49) } },
          { type: "message", message: { role: "assistant", content: [{ type: "text", text: "b".repeat(500) }] } },
          { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "c".repeat(500) }] } },
        ] as any,
      },
    };
    const service = createMemoryService({ registry: {} as any });

    expect(service.countVisibleUserTextChars(session)).toBe(49);
  });

  it("群聊用户文本保留成员稳定标识，且不重复读取 Pi user message", () => {
    const session = {
      sessionManager: {
        getBranch: () => [
          {
            type: "custom",
            customType: MEMORY_USER_TEXT_ENTRY_TYPE,
            data: { text: "我长期负责 Agent 项目", name: "Andy", openId: "ou_1" },
          },
          { type: "message", message: { role: "user", content: "发送者：Andy\n用户消息：\n我长期负责 Agent 项目" } },
          { type: "message", message: { role: "assistant", content: [{ type: "text", text: "已了解。" }] } },
          { type: "compaction", summary: "此前讨论了长期项目。" },
        ] as any,
      },
    };

    const result = collectMemoryConversation(session);

    expect(result.userText).toBe("我长期负责 Agent 项目");
    expect(result.conversationText.match(/我长期负责 Agent 项目/g)).toHaveLength(1);
    expect(result.conversationText).toContain("Andy / ou_1");
    expect(result.compactionSummary).toBe("此前讨论了长期项目。");
  });
});

describe("memory result validation", () => {
  it("接受完整固定分类结构", () => {
    const parsed = parseMemoryExtractionResult(JSON.stringify({
      changed: true,
      reason: "新增长期目标",
      memory_markdown: EMPTY_MEMORY_MARKDOWN.replace("## 长期目标", "## 长期目标\n\n- [2026-08-11] 转向 AI Agent 岗位。"),
    }));

    expect(parsed.changed).toBe(true);
    expect(parsed.memoryMarkdown).toContain("转向 AI Agent 岗位");
  });

  it("拒绝缺分类、凭据和详细医疗隐私", () => {
    expect(() => validateMemoryMarkdown("# 持久化记忆\n\n## 人物信息")).toThrow();
    for (const sensitiveText of [
      "API Key: secret-value",
      "github_pat_11AA22BB33CC44DD55EE66FF",
      "确诊：肺癌，正在接受化疗",
    ]) {
      expect(() => validateMemoryMarkdown(
        EMPTY_MEMORY_MARKDOWN.replace("## 偏好", `## 偏好\n\n- [2026-08-11] ${sensitiveText}`),
      )).toThrow("SENSITIVE_MEMORY_CONTENT");
    }
  });

  it("放行飞书稳定标识，仍拦截真实凭据", () => {
    expect(() => validateMemoryMarkdown(
      EMPTY_MEMORY_MARKDOWN.replace(
        "## 群聊共识",
        "## 群聊共识\n\n- [2026-08-12] Andy / ou_f63b0f6d9b91dca7dc09eca00b02c8af 负责医疗器械软件。",
      ),
    )).not.toThrow();
    expect(() => validateMemoryMarkdown(
      EMPTY_MEMORY_MARKDOWN.replace(
        "## 群聊共识",
        "## 群聊共识\n\n- [2026-08-12] 本群 oc_5a0d5c22cca1b425bd0d0211d5614ca0 的消息 om_x100b68f418ba88b4c00ec68bdc6766d。",
      ),
    )).not.toThrow();
    for (const sensitiveText of [
      "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    ]) {
      expect(() => validateMemoryMarkdown(
        EMPTY_MEMORY_MARKDOWN.replace("## 偏好", `## 偏好\n\n- [2026-08-11] ${sensitiveText}`),
      )).toThrow("SENSITIVE_MEMORY_CONTENT");
    }
  });
});

describe("memory changes", () => {
  it("识别新增、更新和删除", () => {
    const previous = EMPTY_MEMORY_MARKDOWN
      .replace("## 人物信息", "## 人物信息\n\n- [2026-08-10] 用户常住上海。")
      .replace("## 偏好", "## 偏好\n\n- [2026-08-10] 偏好详细回复。")
      .replace("## 长期约束", "## 长期约束\n\n- [2026-08-10] 不使用 Docker。");
    const current = EMPTY_MEMORY_MARKDOWN
      .replace("## 人物信息", "## 人物信息\n\n- [2026-08-10] 用户常住上海。")
      .replace("## 长期目标", "## 长期目标\n\n- [2026-08-11] 转向 AI Agent 岗位。")
      .replace("## 偏好", "## 偏好\n\n- [2026-08-11] 偏好简洁回复。");

    expect(collectMemoryChanges(previous, current)).toEqual([
      { kind: "added", section: "长期目标", text: "转向 AI Agent 岗位。" },
      { kind: "updated", section: "偏好", text: "偏好简洁回复。", previousText: "偏好详细回复。" },
      { kind: "removed", section: "长期约束", text: "不使用 Docker。" },
    ]);
  });
});

describe("memory service persistence", () => {
  it("有变化时原子写入完整 MEMORY.md", async () => {
    const workspaceDir = await createTempDir();
    const completeModel = vi.fn().mockResolvedValue({
      stopReason: "stop",
      content: [{
        type: "text",
        text: JSON.stringify({
          changed: true,
          reason: "新增偏好",
          memory_markdown: EMPTY_MEMORY_MARKDOWN.replace("## 偏好", "## 偏好\n\n- [2026-08-11] 偏好简洁回复。"),
        }),
      }],
    });
    const model = { provider: "cpa", id: "memory-model" } as any;
    const service = createMemoryService({
      registry: {
        find: vi.fn(() => model),
        getApiKeyAndHeaders: vi.fn().mockResolvedValue({ ok: true, apiKey: "test-key", headers: {} }),
      } as any,
      completeModel: completeModel as any,
      now: () => new Date(2026, 7, 11),
    });
    const session = {
      sessionManager: {
        getBranch: () => [
          { type: "custom", customType: MEMORY_USER_TEXT_ENTRY_TYPE, data: { text: "我以后都希望回复尽量简洁直接，不要模板化收尾。" } },
        ] as any,
      },
    };

    await expect(service.extractAndPersist({
      session,
      workspaceDir,
      modelPreference: { provider: "cpa", id: "memory-model" },
    })).resolves.toEqual({
      status: "changed",
      changes: [{ kind: "added", section: "偏好", text: "偏好简洁回复。" }],
    });

    const saved = await readFile(join(workspaceDir, "MEMORY.md"), "utf-8");
    expect(saved).toContain("偏好简洁回复");
    expect(completeModel).toHaveBeenCalledTimes(1);
  });

  it("无变化时不创建 MEMORY.md", async () => {
    const workspaceDir = await createTempDir();
    const service = createMemoryService({
      registry: {
        find: vi.fn(() => ({ provider: "cpa", id: "memory-model" })),
        getApiKeyAndHeaders: vi.fn().mockResolvedValue({ ok: true, apiKey: "test-key", headers: {} }),
      } as any,
      completeModel: vi.fn().mockResolvedValue({
        stopReason: "stop",
        content: [{ type: "text", text: JSON.stringify({ changed: false, reason: "无长期信息", memory_markdown: null }) }],
      }) as any,
    });

    await expect(service.extractAndPersist({
      session: { sessionManager: { getBranch: () => [] } },
      workspaceDir,
      modelPreference: { provider: "cpa", id: "memory-model" },
    })).resolves.toEqual({ status: "unchanged", changes: [] });

    await expect(readFile(join(workspaceDir, "MEMORY.md"), "utf-8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
