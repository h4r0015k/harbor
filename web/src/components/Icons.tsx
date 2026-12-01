import type { JSX } from 'solid-js';

interface IconProps {
  class?: string;
}

interface SvgIconProps extends IconProps {
  strokeWidth?: string;
  children: JSX.Element;
}

function SvgIcon(props: SvgIconProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width={props.strokeWidth ?? '1.5'}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? 'h-3.5 w-3.5'}
    >
      {props.children}
    </svg>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.6">
      <path d="M8 3.25v9.5M3.25 8h9.5" />
    </SvgIcon>
  );
}

export function IconX(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.6">
      <path d="M4 4l8 8M12 4l-8 8" />
    </SvgIcon>
  );
}

export function IconGitBranch(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5v6M11.5 7c0 2.5-7 1.5-7 4" />
    </SvgIcon>
  );
}

export function IconSidebar(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M6 2.5v11" />
    </SvgIcon>
  );
}

export function IconPanelRight(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M10 2.5v11" />
    </SvgIcon>
  );
}

export function IconChevronLeft(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.6">
      <path d="M10 3.5L5.5 8 10 12.5" />
    </SvgIcon>
  );
}

export function IconChevronRight(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.6">
      <path d="M6 3.5L10.5 8 6 12.5" />
    </SvgIcon>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.6">
      <path d="M3.5 6L8 10.5 12.5 6" />
    </SvgIcon>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.7">
      <path d="M3.25 8.5l3 3 6.5-7" />
    </SvgIcon>
  );
}

export function IconRotate(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2.75 7.5a5.25 5.25 0 111.35 3.5" />
      <path d="M2.5 4v3.5H6" />
    </SvgIcon>
  );
}

export function IconSend(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M13.5 2.5L7 9M13.5 2.5l-4 11-2.5-4.5-4.5-2.5 11-4z" />
    </SvgIcon>
  );
}

export function IconTrash(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2.5 4.25h11M6 4.25V2.75h4v1.5M4.5 4.25l.5 9h6l.5-9" />
    </SvgIcon>
  );
}

export function IconMessage(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2.5 3.5h11v7.5h-6l-3 2.25V11h-2V3.5z" />
    </SvgIcon>
  );
}

export function IconExternal(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9v4H3V4h4" />
    </SvgIcon>
  );
}

export function IconFolder(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2 4.5a1 1 0 011-1h3.2l1.3 1.5H13a1 1 0 011 1v6.5a1 1 0 01-1 1H3a1 1 0 01-1-1v-8z" />
    </SvgIcon>
  );
}

export function IconRepo(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M3.5 2.5h9a1 1 0 011 1v9.5a1 1 0 01-1 1h-9a1 1 0 01-1-1V3.5a1 1 0 011-1z" />
      <path d="M5.5 2.5v11.5M8.5 6h2.5M8.5 8.5h2.5" />
    </SvgIcon>
  );
}

export function IconPencil(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M11.5 2.5a1.4 1.4 0 012 2L5.5 12.5l-3 .75.75-3 8.25-7.75z" />
    </SvgIcon>
  );
}

export function IconMultiPane(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M2 9h12M6 9v4.5M10 9v4.5" />
    </SvgIcon>
  );
}

export function IconArrowUp(props: IconProps) {
  return (
    <SvgIcon class={props.class} strokeWidth="1.6">
      <path d="M8 12.5v-9M4 7l4-4 4 4" />
    </SvgIcon>
  );
}

export function IconAlertCircle(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 5.25v3.25M8 10.75h.01" />
    </SvgIcon>
  );
}

export function IconColumns(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M8 2.5v11" />
    </SvgIcon>
  );
}

export function IconSun(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 2v1.25M8 12.75V14M2 8h1.25M12.75 8H14M3.75 3.75l.9.9M11.35 11.35l.9.9M12.25 3.75l-.9.9M4.65 11.35l-.9.9" />
    </SvgIcon>
  );
}

export function IconMoon(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M12.75 9.85A5.25 5.25 0 016.15 3.25a5.5 5.5 0 106.6 6.6z" />
    </SvgIcon>
  );
}

export function IconHelpCircle(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M6.35 6.35a1.75 1.75 0 013.35.7c0 1.15-1.7 1.45-1.7 2.45" />
      <path d="M8 11.4h.01" />
    </SvgIcon>
  );
}
