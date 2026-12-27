import { Clock, Lock, Smile, Users } from "lucide-react";
import { roomRules, type RoomRule } from "@/lib/chat/roomRules";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";

const ICONS: Record<RoomRule["kind"], typeof Clock> = { emotes: Smile, subs: Lock, followers: Users, slow: Clock };

/** What a channel asks of you, beside its name: icons only, with the words in their tooltips. */
export function RoomIcons({ login }: { login: string }) {
  const room = useChat((s) => s.channels[login]?.roomState);
  return roomRules(room).map(({ kind, label }) => {
    const Icon = ICONS[kind];
    return (
      <span key={kind} title={label} role="img" aria-label={label} className="text-muted-foreground">
        <Icon className="size-3" />
      </span>
    );
  });
}

/** The same beside the text you write, or on the "chat in #x" button. */
export function RoomRules({ rules, onButton = false }: { rules: RoomRule[]; onButton?: boolean }) {
  if (!rules.length) return null;
  // In words where there's room for them (index.css): "10m" beside two people can also be read as viewers.
  const words = rules.length < 3;
  return (
    <span className={cn("zc-room-rules flex shrink-0 items-center gap-2 text-xs font-normal", !onButton && "px-1 text-muted-foreground")} data-testid="room-rules">
      {rules.map(({ kind, label, short }) => {
        const Icon = ICONS[kind];
        return (
          <span key={kind} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums" title={label}>
            <Icon aria-hidden className="size-3.5" />
            <span aria-hidden className={cn("zc-rule-word", words && "zc-rule-short")}>
              {short}
            </span>
            {words ? (
              <span aria-hidden className="zc-rule-long">
                {label}
              </span>
            ) : null}
            <span className="sr-only">{label}</span>
          </span>
        );
      })}
    </span>
  );
}
