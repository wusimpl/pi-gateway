import { setMaxListeners } from "node:events";
import type { ConversationTarget } from "../conversation.js";
import type { MemoryChange, MemoryConfirmationResult } from "../pi/memory.js";
import type { UserIdentity } from "../types.js";
import { createFeishuChoiceRequestId, FEISHU_CHOICE_INTERACTION_TYPE } from "./choice-card.js";
import type { FeishuChoiceInteractionStore } from "./choice-interactions.js";
import type { FeishuMessenger } from "./send.js";

export type MemoryChangesConfirmer = (input: {
  identity: UserIdentity;
  conversationTarget?: ConversationTarget;
  changes: MemoryChange[];
}) => Promise<MemoryConfirmationResult>;

export function buildMemoryConfirmationCard(requestId: string, changes: MemoryChange[]): Record<string, unknown> {
  return {
    schema: "2.0",
    config: { wide_screen_mode: true, enable_forward: false },
    header: { title: { tag: "plain_text", content: "确认记忆变更" }, template: "blue" },
    body: {
      direction: "vertical",
      elements: changes.flatMap((change, index) => {
        const kind = change.kind === "added" ? "新增" : change.kind === "updated" ? "修改" : "删除";
        return [
          {
            tag: "markdown",
            content: `${index + 1}. **${kind} · ${escapeMarkdown(change.section)}**\n${change.kind === "updated" ? `原：${escapeMarkdown(change.previousText ?? "")}\n改为：` : ""}${escapeMarkdown(change.text)}`,
          },
          {
            tag: "select_static",
            placeholder: { tag: "plain_text", content: "请选择确认或放弃" },
            type: "default",
            width: "fill",
            options: [
              { text: { tag: "plain_text", content: `确认${kind}` }, value: "accept" },
              { text: { tag: "plain_text", content: change.kind === "added" ? "放弃不新增" : `放弃${kind}` }, value: "reject" },
            ],
            behaviors: [{ type: "callback", value: { interaction_type: FEISHU_CHOICE_INTERACTION_TYPE, request_id: `${requestId}:${index}` } }],
          },
        ];
      }),
    },
  };
}

export function createMemoryChangesConfirmer(
  messenger: Pick<FeishuMessenger, "sendFeishuMessage" | "sendFeishuMessageToTarget">,
  choiceStore: Pick<FeishuChoiceInteractionStore, "waitForChoice">,
): MemoryChangesConfirmer {
  return async (input) => {
    const requestId = createFeishuChoiceRequestId();
    const controller = new AbortController();
    setMaxListeners(Math.max(10, input.changes.length), controller.signal);
    // 每条独立等待，共用取消信号；所有条目决定后才提交，不做部分写入。
    const waiting = Promise.all(input.changes.map((_, index) => choiceStore.waitForChoice({
      requestId: `${requestId}:${index}`, openId: input.identity.openId,
      options: [{ label: "确认", value: "accept" }, { label: "放弃", value: "reject" }],
      timeoutMs: 30 * 60 * 1000, signal: controller.signal,
    }).then((result) => {
      if (result.status !== "answered") controller.abort();
      return result;
    })));
    try {
      const card = buildMemoryConfirmationCard(requestId, input.changes);
      const messageId = input.conversationTarget && input.conversationTarget.kind !== "p2p"
        ? await messenger.sendFeishuMessageToTarget(input.conversationTarget, "interactive", card)
        : await messenger.sendFeishuMessage(input.identity.openId, "interactive", card);
      if (!messageId) throw new Error("MEMORY_CONFIRMATION_SEND_FAILED");
      const results = await waiting;
      const incomplete = results.find((result) => result.status === "timeout")
        ?? results.find((result) => result.status !== "answered");
      if (incomplete) return { status: incomplete.status };
      return { status: "answered", selectedIndices: results.flatMap((result, index) => result.selected === "accept" ? [index] : []) };
    } catch (error) {
      controller.abort();
      await waiting;
      throw error;
    }
  };
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}\[\]()#+\-.!|>]/g, "\\$&");
}
