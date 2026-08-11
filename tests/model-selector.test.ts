import { describe, expect, it, vi } from "vitest";
import { parseFeishuChoiceCardAction } from "../src/feishu/choice-card.js";
import { createFeishuMemoryModelSelector } from "../src/feishu/model-selector.js";

const models = [
  {
    order: 1,
    provider: "cpa",
    id: "gpt-memory",
    label: "cpa/gpt-memory",
    model: {},
  },
  {
    order: 2,
    provider: "zen",
    id: "memory-large",
    label: "zen/memory-large",
    model: {},
  },
] as any;

describe("memory model selector", () => {
  it("能从飞书下拉组件回调中解析用户和模型选项", () => {
    expect(parseFeishuChoiceCardAction({
      event: {
        operator: { open_id: "ou_admin" },
        action: {
          tag: "select_static",
          option: "zen/memory-large",
          value: {
            interaction_type: "pi.ask_user_choice",
            request_id: "request_1",
          },
        },
      },
    })).toEqual({
      requestId: "request_1",
      openId: "ou_admin",
      optionValue: "zen/memory-large",
      optionLabel: undefined,
    });
  });

  it("发送包含全部模型的单选下拉卡片并等待当前用户选择", async () => {
    const sendFeishuMessage = vi.fn().mockResolvedValue("om_selector_1");
    const waitForChoice = vi.fn().mockResolvedValue({
      status: "answered",
      request_id: "request_1",
      selected: "zen/memory-large",
    });
    const selector = createFeishuMemoryModelSelector(
      { sendFeishuMessage } as any,
      { waitForChoice } as any,
    );

    await expect(selector.select({
      identity: { openId: "ou_admin" },
      models,
      currentModel: { provider: "cpa", id: "gpt-memory" },
    })).resolves.toMatchObject({
      status: "answered",
      selected: "zen/memory-large",
    });

    expect(sendFeishuMessage).toHaveBeenCalledWith(
      "ou_admin",
      "interactive",
      expect.objectContaining({ schema: "2.0" }),
    );
    const card = sendFeishuMessage.mock.calls[0][2];
    expect(card.body.elements[1]).toMatchObject({
      tag: "select_static",
      options: [
        { text: { tag: "plain_text", content: "cpa/gpt-memory" }, value: "cpa/gpt-memory" },
        { text: { tag: "plain_text", content: "zen/memory-large" }, value: "zen/memory-large" },
      ],
      behaviors: [
        {
          type: "callback",
          value: expect.objectContaining({
            interaction_type: "pi.ask_user_choice",
            request_id: expect.any(String),
          }),
        },
      ],
    });
    expect(waitForChoice).toHaveBeenCalledWith(expect.objectContaining({
      openId: "ou_admin",
      options: [
        { label: "cpa/gpt-memory", value: "cpa/gpt-memory" },
        { label: "zen/memory-large", value: "zen/memory-large" },
      ],
    }));
  });
});
