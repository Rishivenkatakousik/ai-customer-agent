"use client";

import { ArrowUp, Loader2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const MAX_LENGTH = 4000;

export function ChatComposer({
  onSend,
  disabled,
  busy,
  hint,
}: {
  onSend: (text: string) => void;
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
}) {
  const [text, setText] = useState("");
  const canSend = text.trim().length > 0 && !disabled && !busy;

  const submit = () => {
    if (!canSend) return;
    onSend(text);
    setText("");
  };

  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex items-end gap-2 rounded-2xl border bg-background p-2 shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, MAX_LENGTH))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={disabled ? "" : "Ask about an order, a refund or our policies…"}
          disabled={disabled}
          rows={1}
          aria-label="Message"
          className="max-h-40 min-h-9 flex-1 resize-none border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        <Button type="submit" size="icon" disabled={!canSend} aria-label="Send message">
          {busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}
        </Button>
      </div>
      <p className="px-2 text-xs text-muted-foreground">{hint ?? "Enter to send · Shift+Enter for a new line"}</p>
    </form>
  );
}
