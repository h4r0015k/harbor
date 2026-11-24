import { createSignal } from 'solid-js';

interface InlineRenameInputProps {
  initialValue: string;
  class?: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}

export function InlineRenameInput(props: InlineRenameInputProps) {
  const [draft, setDraft] = createSignal(props.initialValue);
  let finished = false;

  const commit = () => {
    if (finished) return;
    finished = true;
    const trimmed = draft().trim();
    if (trimmed && trimmed !== props.initialValue) {
      props.onCommit(trimmed);
    } else {
      props.onCancel();
    }
  };

  const cancel = () => {
    if (finished) return;
    finished = true;
    props.onCancel();
  };

  return (
    <input
      ref={(el) => {
        queueMicrotask(() => {
          el.focus();
          el.select();
        });
      }}
      type="text"
      aria-label="Rename agent"
      value={draft()}
      onInput={(e) => setDraft(e.currentTarget.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      }}
      class={
        props.class ??
        'min-w-0 flex-1 rounded border border-border-strong bg-canvas px-1.5 py-0.5 text-[13px] font-medium text-fg focus:outline-none'
      }
    />
  );
}
