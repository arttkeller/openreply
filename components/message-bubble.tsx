import type { ThreadMessage } from "@/app/api/instagram/conversations/[id]/route";
import { useI18n } from "@/lib/i18n/provider";

export function MessageBubble({
  message: { text, buttons, fromMe },
  time,
}: {
  message: Pick<ThreadMessage, "text" | "buttons" | "fromMe">;
  time: string;
}) {
  const { t } = useI18n();
  return (
    <div className={`flex ${fromMe ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[75%] rounded-lg px-3 py-2 text-sm ${
          fromMe
            ? "bg-accent text-white"
            : "bg-surface text-foreground border border-border"
        }`}
      >
        <p className="whitespace-pre-wrap break-words">{text || t("(no text)")}</p>
        {buttons?.map((title, index) => (
          <p
            key={index}
            className="mt-2 break-words rounded border border-current px-3 py-1.5 text-center text-xs font-medium"
          >
            {title}
          </p>
        ))}
        <p className={`mt-1 text-[10px] ${fromMe ? "text-white/70" : "text-zinc-500"}`}>
          {time}
        </p>
      </div>
    </div>
  );
}
