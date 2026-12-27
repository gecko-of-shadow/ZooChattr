/** Puts the caret in the message box. Without one (read only, logged out), the view switch gets the focus. */
export function focusMessageBox(channel: string): void {
  const box =
    document.querySelector<HTMLElement>(`[data-composer="${CSS.escape(channel)}"]`) ??
    // With "Confirm channel before typing" the box shows its "chat in #channel" button instead of the input.
    document.querySelector<HTMLElement>("[data-testid='channel-switch-unlock']") ??
    document.querySelector<HTMLElement>("[data-testid='bottom-bar-left'] [role='radio'][aria-checked='true']");
  box?.focus();
}
