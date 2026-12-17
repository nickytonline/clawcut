import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, History, SquarePen } from "lucide-react";
import { useMemo } from "react";
import type { RefObject } from "react";
import { uid } from "./model";
import type { Conversation } from "./model";

type Chat = {
  id: string;
  title: string;
  count: number;
  updated?: string;
};

function recentChats(history: Conversation) {
  const chats = new Map<string, Chat>();
  for (const { chatId, question, completedAt } of history) {
    const previous = chats.get(chatId);
    // Reinsert resumed chats so the last exchange determines recency.
    chats.delete(chatId);
    chats.set(chatId, {
      id: chatId,
      title: previous?.title ?? question,
      count: (previous?.count ?? 0) + 1,
      updated: completedAt,
    });
  }
  return Array.from(chats.values()).reverse();
}

export function ChatPicker({
  history,
  active,
  disabled,
  onSelect,
  composer,
}: {
  history?: Conversation;
  active?: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  composer: RefObject<HTMLTextAreaElement | null>;
}) {
  const chats = useMemo(() => recentChats(history ?? []), [history]);
  const current = chats.find((chat) => chat.id === active);
  return (
    <div className="chat-picker row">
      <Menu.Root>
        <Menu.Trigger
          className="chat-history"
          aria-label="Chat history"
          title={current?.title ?? "Chat history"}
          disabled={disabled || !chats.length}
        >
          <History />
          <span className="truncate">{current?.title ?? "Chat history"}</span>
          <ChevronDown />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="z-30" sideOffset={6} align="start" collisionPadding={8}>
            <Menu.Popup
              className="media-menu chat-menu"
              aria-label="Project chats"
              finalFocus={composer}
            >
              <div className="prompt-heading">Saved in this project</div>
              <Menu.RadioGroup value={current?.id ?? ""} onValueChange={onSelect}>
                {chats.map((chat) => (
                  <Menu.RadioItem
                    key={chat.id}
                    value={chat.id}
                    label={chat.title}
                    title={chat.title}
                    closeOnClick
                  >
                    <div className="min-w-0 grow">
                      <div className="truncate">{chat.title}</div>
                      <small>
                        {chat.updated &&
                          new Date(chat.updated).toLocaleString(undefined, {
                            dateStyle: "short",
                            timeStyle: "short",
                          }) + " · "}
                        {chat.count} {chat.count === 1 ? "exchange" : "exchanges"}
                      </small>
                    </div>
                    <Menu.RadioItemIndicator>
                      <Check />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <button type="button" disabled={disabled} onClick={() => onSelect(uid())}>
        <SquarePen /> New chat
      </button>
    </div>
  );
}
