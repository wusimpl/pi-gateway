import { describe, expect, it, vi } from "vitest";
import { parseFeishuChoiceCardAction } from "../src/feishu/choice-card.js";
import { createFeishuCommandSelector } from "../src/feishu/command-selector.js";

const groupTarget = {
  kind: "group" as const,
  key: "oc_1",
  receiveIdType: "chat_id" as const,
  receiveId: "oc_1",
  chatId: "oc_1",
};

describe("command selector", () => {
  it("群聊选择器发送到当前群，而不是用户私聊", async () => {
    const sendFeishuMessage = vi.fn();
    const sendFeishuMessageToTarget = vi.fn().mockResolvedValue("om_group");
    const waitForChoice = vi.fn().mockResolvedValue({
      status: "answered",
      request_id: "request_1",
      selected: "on",
    });
    const selector = createFeishuCommandSelector(
      { sendFeishuMessage, sendFeishuMessageToTarget } as any,
      { waitForChoice } as any,
    );

    await expect(selector.select({
      identity: { openId: "ou_1" },
      conversationTarget: groupTarget,
      commandName: "route",
      title: "test title",
      question: "test question",
      options: [{ label: "test option", value: "on" }],
    })).resolves.toEqual({ status: "answered", selected: "on", selectedValues: undefined });

    expect(sendFeishuMessageToTarget).toHaveBeenCalledWith(
      groupTarget,
      "interactive",
      expect.objectContaining({ schema: "2.0" }),
    );
    expect(sendFeishuMessage).not.toHaveBeenCalled();
  });

  it("工具多选使用官方表单结构并解析 form_value", async () => {
    expect(parseFeishuChoiceCardAction({
      event: {
        operator: { open_id: "ou_1" },
        action: {
          tag: "button",
          value: {
            interaction_type: "pi.ask_user_choice",
            request_id: "request_2",
          },
          form_value: {
            selected_options: ["read", "grep"],
          },
        },
      },
    })).toEqual({
      requestId: "request_2",
      openId: "ou_1",
      optionValues: ["read", "grep"],
      optionLabel: undefined,
    });

    const sendFeishuMessage = vi.fn().mockResolvedValue("om_tools");
    const waitForChoice = vi.fn().mockResolvedValue({
      status: "answered",
      request_id: "request_2",
      selected_values: ["read", "grep"],
    });
    const selector = createFeishuCommandSelector(
      { sendFeishuMessage, sendFeishuMessageToTarget: vi.fn() } as any,
      { waitForChoice } as any,
    );

    await selector.select({
      identity: { openId: "ou_1" },
      commandName: "tools",
      title: "test title",
      question: "test question",
      options: [
        { label: "read", value: "read" },
        { label: "grep", value: "grep" },
      ],
      multiple: true,
      selectedValues: ["read"],
    });

    const card = sendFeishuMessage.mock.calls[0][2];
    const form = card.body.elements[1];
    expect(form).toMatchObject({ tag: "form", name: "choice_form" });
    expect(form.elements[0]).toMatchObject({
      tag: "multi_select_static",
      name: "selected_options",
      selected_values: ["read"],
    });
    expect(form.elements[1]).toMatchObject({
      tag: "button",
      form_action_type: "submit",
      behaviors: [{ type: "callback", value: expect.any(Object) }],
    });
  });
});
