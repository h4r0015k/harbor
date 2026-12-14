import type { TestOwner, TestStage } from '../../types';

export interface AddTestFormProps {
  title: string;
  owner: TestOwner;
  stage: TestStage;
  expected: string;
  onTitleInput: (value: string) => void;
  onOwnerChange: (owner: TestOwner) => void;
  onStageChange: (stage: TestStage) => void;
  onExpectedInput: (value: string) => void;
  onCancel: () => void;
  onSubmit: (e: Event) => void;
}

export function AddTestForm(props: AddTestFormProps) {
  return (
    <form
      onSubmit={(e) => props.onSubmit(e)}
      class="border-b border-border bg-surface/60 px-4 py-2.5 space-y-2 shrink-0"
    >
      <div class="flex items-center gap-2">
        <input
          type="text"
          autofocus
          value={props.title}
          onInput={(e) => props.onTitleInput(e.currentTarget.value)}
          placeholder="What should be verified?"
          class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
        />
        <div class="inline-flex rounded border border-border bg-canvas p-0.5 text-2xs shrink-0">
          <button
            type="button"
            onClick={() => props.onOwnerChange('agent')}
            class={`rounded px-2 py-0.5 transition cursor-pointer ${
              props.owner === 'agent'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg'
            }`}
          >
            Claude
          </button>
          <button
            type="button"
            onClick={() => props.onOwnerChange('user')}
            class={`rounded px-2 py-0.5 transition cursor-pointer ${
              props.owner === 'user'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg'
            }`}
          >
            Manual
          </button>
        </div>
        <div class="inline-flex rounded border border-border bg-canvas p-0.5 text-2xs shrink-0">
          <button
            type="button"
            onClick={() => props.onStageChange('local')}
            class={`rounded px-2 py-0.5 transition cursor-pointer ${
              props.stage === 'local'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg'
            }`}
          >
            Local
          </button>
          <button
            type="button"
            onClick={() => props.onStageChange('post_deploy')}
            class={`rounded px-2 py-0.5 transition cursor-pointer ${
              props.stage === 'post_deploy'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg'
            }`}
          >
            Post-deploy
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <input
          type="text"
          value={props.expected}
          onInput={(e) => props.onExpectedInput(e.currentTarget.value)}
          placeholder={
            props.owner === 'agent'
              ? 'Optional command (e.g. go test -run TestFoo ./...)'
              : 'Optional expected outcome'
          }
          class="min-w-0 flex-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
        />
        <button
          type="button"
          onClick={() => props.onCancel()}
          class="rounded px-2 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!props.title.trim()}
          class="rounded bg-primary-bg px-2.5 py-1 text-2xs font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
        >
          Add test
        </button>
      </div>
    </form>
  );
}
