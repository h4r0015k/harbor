import { createEffect, onCleanup } from 'solid-js';

/**
 * Closes a popover or menu when the user clicks outside its anchor or presses Escape.
 */
export function useDismissible(
  isOpen: () => boolean,
  anchorSelector: () => string,
  onClose: () => void,
): void {
  createEffect(() => {
    if (!isOpen()) return;
    const selector = anchorSelector();

    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest(selector)) {
        return;
      }
      onClose();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    });
  });
}
