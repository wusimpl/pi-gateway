import { describe, expect, it, vi } from "vitest";
import { buildMemoryConfirmationCard, createMemoryChangesConfirmer } from "./memory-confirmation.js";
import { parseFeishuChoiceCardAction } from "./choice-card.js";
import { createFeishuChoiceInteractionStore } from "./choice-interactions.js";

const changes = [
  { kind: "added" as const, section: "偏好", text: "new-content" },
  { kind: "updated" as const, section: "偏好", text: "updated-content", previousText: "old-content" },
  { kind: "removed" as const, section: "偏好", text: "removed-content" },
];
function callback(requestId: string, openId: string, option: string) {
  return parseFeishuChoiceCardAction({ operator: { open_id: openId }, action: {
    value: { interaction_type: "pi.ask_user_choice", request_id: requestId }, option,
  } })!;
}
function selectors(card: any): any[] {
  return card.body.elements.filter((element: any) => element.tag === "select_static");
}
function requestIds(card: any): string[] {
  return selectors(card).map((select) => select.behaviors[0].value.request_id);
}

describe("memory confirmation", () => {
  it("places one initially empty two-option dropdown per change in a single card without forms or buttons", () => {
    const card = buildMemoryConfirmationCard("r", changes) as any;
    expect(card.schema).toBe("2.0");
    expect(card.body.elements.map((element: any) => element.tag)).toEqual(changes.flatMap(() => ["markdown", "select_static"]));
    const selects = selectors(card);
    expect(requestIds(card)).toEqual(["r:0", "r:1", "r:2"]);
    for (const select of selects) {
      expect(select.initial_option).toBeUndefined();
      expect(select.options.map((option: any) => option.value)).toEqual(["accept", "reject"]);
      expect(select.behaviors[0].type).toBe("callback");
    }
  });

  it("rejects other users and invalid values, waits for every decision and returns only accepted indices", async () => {
    const store = createFeishuChoiceInteractionStore();
    let ids: string[] = [];
    const messenger = { sendFeishuMessage: vi.fn(async (_id, _type, card: any) => {
      ids = requestIds(card);
      return "message";
    }), sendFeishuMessageToTarget: vi.fn() };
    const confirm = createMemoryChangesConfirmer(messenger, store);
    let settled = false;
    const running = confirm({ identity: { openId: "owner" }, changes }).then((result) => { settled = true; return result; });
    await vi.waitFor(() => expect(messenger.sendFeishuMessage).toHaveBeenCalledOnce());
    expect(store.handleCardAction(callback(ids[0], "other", "accept")).toast.type).toBe("warning");
    expect(store.handleCardAction(callback(ids[0], "owner", "invalid")).toast.type).toBe("warning");
    expect(store.handleCardAction(callback(ids[1], "owner", "accept")).toast.type).toBe("success");
    expect(store.handleCardAction(callback(ids[1], "owner", "reject")).toast.type).toBe("warning");
    expect(store.handleCardAction(callback(ids[0], "owner", "reject")).toast.type).toBe("success");
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(store.handleCardAction(callback(ids[2], "owner", "accept")).toast.type).toBe("success");
    expect(await running).toEqual({ status: "answered", selectedIndices: [1, 2] });
    expect(store.handleCardAction(callback(ids[2], "owner", "accept")).toast.type).toBe("warning");
  });

  it("supports rejecting all changes", async () => {
    const store = createFeishuChoiceInteractionStore();
    const send = vi.fn(async (_id, _type, card: any) => {
      for (const id of requestIds(card)) store.handleCardAction(callback(id, "owner", "reject"));
      return "message";
    });
    const confirm = createMemoryChangesConfirmer({ sendFeishuMessage: send, sendFeishuMessageToTarget: vi.fn() }, store);
    expect(await confirm({ identity: { openId: "owner" }, changes })).toEqual({ status: "answered", selectedIndices: [] });
  });

  it("cleans up every pending dropdown when sending fails", async () => {
    const store = createFeishuChoiceInteractionStore();
    let ids: string[] = [];
    const send = vi.fn(async (_id, _type, card: any) => {
      ids = requestIds(card);
      throw new Error("send-failed");
    });
    const confirm = createMemoryChangesConfirmer({ sendFeishuMessage: send, sendFeishuMessageToTarget: vi.fn() }, store);
    await expect(confirm({ identity: { openId: "owner" }, changes })).rejects.toThrow("send-failed");
    for (const id of ids) expect(store.handleCardAction(callback(id, "owner", "accept")).toast.type).toBe("warning");
  });

  it("discards partial decisions and releases all waits on timeout", async () => {
    vi.useFakeTimers();
    try {
      const store = createFeishuChoiceInteractionStore();
      let ids: string[] = [];
      const confirm = createMemoryChangesConfirmer({
        sendFeishuMessage: vi.fn(async (_id, _type, card: any) => {
          ids = requestIds(card);
          store.handleCardAction(callback(ids[0], "owner", "accept"));
          return "message";
        }),
        sendFeishuMessageToTarget: vi.fn(),
      }, store);
      const running = confirm({ identity: { openId: "owner" }, changes });
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
      expect(await running).toEqual({ status: "timeout" });
      for (const id of ids) expect(store.handleCardAction(callback(id, "owner", "accept")).toast.type).toBe("warning");
    } finally {
      vi.useRealTimers();
    }
  });
});
