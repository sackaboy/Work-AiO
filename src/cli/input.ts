/** Keyboard and clipboard rules of the terminal, kept apart from xterm so they can be tested. */

/** Bytes for the macOS cursor shortcuts, or null when xterm should handle the key. */
export function cursorKeys(event: KeyboardEvent): string | null {
  if (event.ctrlKey || event.shiftKey || event.altKey === event.metaKey) return null;
  if (event.key === "ArrowLeft") return event.altKey ? "\x1bb" : "\x01";
  if (event.key === "ArrowRight") return event.altKey ? "\x1bf" : "\x05";
  return null;
}

/**
 * Bytes for Shift+Enter, or null for any other key. xterm sends the same as for
 * Enter, so agents would send the message off; they take Option+Enter as a new line.
 */
export function newLineKey(event: KeyboardEvent): string | null {
  if (event.key !== "Enter" || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return null;
  return "\x1b\r";
}

/**
 * Input methods such as OpenKey replace a whole syllable with one key event
 * ("ường"). xterm would keep only its first letter, so it is sent from here.
 */
export function typedText(event: KeyboardEvent): string | null {
  if (event.type !== "keypress" || event.ctrlKey || event.metaKey) return null;
  return event.key.length > 1 && event.key !== "Enter" ? event.key : null;
}

/**
 * Sends input one request at a time: separate requests may arrive out of order,
 * which would shuffle fast typing. What is typed meanwhile goes out together.
 */
export function createInputQueue(send: (data: string) => Promise<void>): (data: string) => void {
  let waiting = "";
  let sending = false;
  return (data) => {
    waiting += data;
    if (sending) return;
    sending = true;
    void (async () => {
      while (waiting) {
        const next = waiting;
        waiting = "";
        await send(next).catch(() => {});
      }
      sending = false;
    })();
  };
}

/** The pasted image, unless there is text too (Office copies both). */
export function pastedImage(clipboard: DataTransfer | null): File | null {
  if (!clipboard || clipboard.getData("text/plain")) return null;
  return Array.from(clipboard.files).find((file) => file.type.startsWith("image/")) ?? null;
}
