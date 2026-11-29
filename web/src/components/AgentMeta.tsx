import { Show } from 'solid-js';
import type {
  AgentStatus,
  DiffFile,
  IssueSeverity,
  TargetKind,
} from '../types';
import { IconFolder, IconGitBranch, IconRepo } from './Icons';

export const AGENT_STATUS_META: Record<
  AgentStatus,
  { label: string; dotClass: string }
> = {
  starting: {
    label: 'starting',
    dotClass: 'bg-info animate-pulse',
  },
  working: {
    label: 'working',
    dotClass: 'bg-ok animate-pulse',
  },
  needs_attention: {
    label: 'needs input',
    dotClass: 'bg-warn animate-pulse',
  },
  idle: {
    label: 'idle',
    dotClass: 'bg-fg-subtle',
  },
  exited: {
    label: 'exited',
    dotClass: 'bg-border-strong',
  },
};

export const FILE_STATUS_META: Record<
  DiffFile['status'],
  { label: string; textClass: string }
> = {
  modified: { label: 'M', textClass: 'text-warn' },
  added: { label: 'A', textClass: 'text-ok' },
  deleted: { label: 'D', textClass: 'text-danger' },
  renamed: { label: 'R', textClass: 'text-info' },
};

export const ISSUE_SEVERITY_RANK: Record<IssueSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export const ISSUE_SEVERITY_META: Record<
  IssueSeverity,
  {
    label: string;
    shortLabel: string;
    dot: string;
    text: string;
    badge: string;
    borderLeft: string;
    surface: string;
  }
> = {
  critical: {
    label: 'critical',
    shortLabel: 'crit',
    dot: 'bg-danger',
    text: 'text-danger',
    badge: 'border-danger bg-danger text-canvas font-bold',
    borderLeft: 'border-l-danger',
    surface: 'border-y border-danger-border bg-danger-bg',
  },
  high: {
    label: 'high',
    shortLabel: 'high',
    dot: 'bg-danger/85',
    text: 'text-danger',
    badge: 'border-danger-border bg-danger-bg/70 text-danger',
    borderLeft: 'border-l-danger',
    surface: 'border-y border-danger-border bg-danger-bg',
  },
  medium: {
    label: 'medium',
    shortLabel: 'med',
    dot: 'bg-warn',
    text: 'text-warn',
    badge: 'border-warn-border bg-warn-bg text-warn',
    borderLeft: 'border-l-warn',
    surface: 'border-y border-warn-border bg-warn-bg',
  },
  low: {
    label: 'low',
    shortLabel: 'low',
    dot: 'bg-info',
    text: 'text-info',
    badge: 'border-info-border bg-info-bg text-info',
    borderLeft: 'border-l-info',
    surface: 'border-y border-info-border bg-info-bg',
  },
};

export function TargetKindIcon(props: { kind: TargetKind; class?: string }) {
  const iconClass = () => props.class ?? 'h-3 w-3 shrink-0 text-fg-subtle';
  return (
    <Show
      when={props.kind === 'folder'}
      fallback={
        <Show
          when={props.kind === 'repo'}
          fallback={<IconGitBranch class={iconClass()} />}
        >
          <IconRepo class={iconClass()} />
        </Show>
      }
    >
      <IconFolder class={iconClass()} />
    </Show>
  );
}
