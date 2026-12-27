import { Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { chat } from "@/lib/chat/controller";
import { cn } from "@/lib/utils";
import { useChat } from "@/store/chat";

/** Speaker button on a chat's header: read this chat aloud. Only shown while text to speech is on in Settings. */
export function TtsToggle({ login, name }: { login: string; name: string }) {
  const enabled = useChat((s) => s.settings.tts.enabled);
  const on = useChat((s) => s.settings.tts.channels.includes(login));
  if (!enabled) return null;
  const Icon = on ? Volume2 : VolumeX;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className={cn("zc-tts relative shrink-0 focus-visible:z-10", on ? "text-accent-2" : "text-muted-foreground")}
      onClick={() => chat.toggleTtsChannel(login)}
      aria-pressed={on}
      aria-label={on ? `Stop reading #${name} aloud` : `Read #${name} aloud`}
      title={on ? "Reading this chat aloud. Click to stop." : "Read this chat aloud"}
      data-testid={`tts-toggle-${login}`}
    >
      <Icon className="size-3.5" />
    </Button>
  );
}
