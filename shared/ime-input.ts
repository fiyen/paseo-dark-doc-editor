/**
 * Pure helper deciding whether the empty/non-empty state transitioned, so action buttons
 * stay reactive without forcing parent re-renders on every Android IME keystroke.
 */
export function computeNonEmptyTransition(
  prevNonEmpty: boolean,
  nextText: string,
): boolean | null {
  const nextNonEmpty = nextText.trim().length > 0;
  return nextNonEmpty !== prevNonEmpty ? nextNonEmpty : null;
}
