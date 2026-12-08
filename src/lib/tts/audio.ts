/** Plays one base64 MP3 clip at a time, from memory (no temp files). */
export interface TtsPlayer {
  /** Resolves when the clip ends, fails, or is stopped. */
  play(base64Mp3: string, volume: number): Promise<void>;
  stop(): void;
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export class AudioElementPlayer implements TtsPlayer {
  private current: { audio: HTMLAudioElement; url: string; done: () => void } | null = null;

  play(base64Mp3: string, volume: number): Promise<void> {
    this.stop();
    return new Promise<void>((resolve) => {
      let url = "";
      try {
        url = URL.createObjectURL(new Blob([base64ToBytes(base64Mp3) as BlobPart], { type: "audio/mpeg" }));
      } catch {
        resolve();
        return;
      }
      const audio = new Audio(url);
      audio.volume = Math.min(1, Math.max(0, volume));
      const done = () => {
        if (this.current?.audio === audio) this.current = null;
        audio.onended = null;
        audio.onerror = null;
        URL.revokeObjectURL(url);
        resolve();
      };
      this.current = { audio, url, done };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
  }

  stop(): void {
    const current = this.current;
    if (!current) return;
    this.current = null;
    current.audio.pause();
    current.done();
  }
}
