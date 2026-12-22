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

export function IconHarbor(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M8 2.2v10.8" />
      <path d="M5 5.2h6" />
      <path d="M3.5 10.2a4.5 4.5 0 009 0" />
    </SvgIcon>
  );
}

export function IconGitHub(props: IconProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="currentColor"
      class={props.class ?? 'h-3.5 w-3.5'}
    >
      <path d="M8 1.2a6.8 6.8 0 00-2.15 13.25c.34.06.46-.15.46-.33v-1.26c-1.88.41-2.28-.8-2.28-.8-.3-.78-.75-.99-.75-.99-.61-.42.05-.41.05-.41.68.05 1.04.7 1.04.7.6 1.03 1.58.73 1.96.56.06-.44.24-.73.43-.9-1.5-.17-3.08-.75-3.08-3.34 0-.74.26-1.34.7-1.82-.07-.17-.3-.86.07-1.8 0 0 .57-.18 1.87.7a6.5 6.5 0 013.4 0c1.3-.88 1.87-.7 1.87-.7.37.94.14 1.63.07 1.8.43.48.7 1.08.7 1.82 0 2.6-1.58 3.17-3.09 3.33.24.21.46.62.46 1.25v1.85c0 .18.12.4.47.33A6.8 6.8 0 008 1.2z" />
    </svg>
  );
}

export function IconCopy(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.4" />
      <path d="M10.5 5.5V3.9a1.4 1.4 0 00-1.4-1.4H3.9a1.4 1.4 0 00-1.4 1.4v5.2a1.4 1.4 0 001.4 1.4h1.6" />
    </SvgIcon>
  );
}

export function IconKeyboard(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="1.8" y="3.8" width="12.4" height="8.4" rx="1.4" />
      <path d="M4.5 6.8h.01M7 6.8h.01M9.5 6.8h.01M11.8 6.8h.01M5.5 9.6h5" />
    </SvgIcon>
  );
}

export function IconRocket(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M9.5 2.5c2.2 0 4 1.8 4 4 0 3.2-2.8 5.2-5.2 6.1L5.8 10.1C6.7 7.7 8.7 2.5 9.5 2.5Z" />
      <path d="M6.6 8.3 3.5 8.8l2-2.6M7.7 9.4l-.5 3.1 2.6-2" />
      <circle cx="10.2" cy="5.8" r="1" />
    </SvgIcon>
  );
}

export function IconPlay(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M4.5 3.2 12.5 8l-8 4.8V3.2Z" />
    </SvgIcon>
  );
}

export function IconStop(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="4" y="4" width="8" height="8" rx="1.2" />
    </SvgIcon>
  );
}

export function IconShield(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M8 2.2 13 4.2v3.6c0 3.2-2.1 5.4-5 6.3-2.9-.9-5-3.1-5-6.3V4.2l5-2Z" />
    </SvgIcon>
  );
}

export function IconListChecks(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2.5 5.25l1.25 1.25 2.25-2.5M2.5 10.75l1.25 1.25 2.25-2.5" />
      <path d="M8 5.25h5.5M8 10.75h5.5" />
    </SvgIcon>
  );
}

export function IconFileDiff(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M4 2.25h5.25L12.75 5.75v7.5a1 1 0 01-1 1H4a1 1 0 01-1-1v-10a1 1 0 011-1z" />
      <path d="M9 2.25v3.5h3.5M8 7.5v3M6.5 9h3M6.5 12h3" />
    </SvgIcon>
  );
}

export function IconGitPullRequest(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="4.5" cy="3.75" r="1.4" />
      <circle cx="4.5" cy="12.25" r="1.4" />
      <path d="M4.5 5.15v5.7" />
      <circle cx="11.5" cy="12.25" r="1.4" />
      <path d="M11.5 10.85V6.5a2 2 0 00-2-2H7.75" />
      <path d="M9.25 3L7.5 4.5 9.25 6" />
    </SvgIcon>
  );
}

export function IconLayoutStd(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M9.75 3v10" />
    </SvgIcon>
  );
}

export function IconLayoutWide(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M6.5 3v10" />
    </SvgIcon>
  );
}

export function IconLayoutFull(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <rect x="3.75" y="4.75" width="8.5" height="6.5" rx="0.6" />
    </SvgIcon>
  );
}

export function IconFlask(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M6 2.5h4" />
      <path d="M6.75 2.5v3.7L3.5 11.9a1.2 1.2 0 001.04 1.8h6.92a1.2 1.2 0 001.04-1.8L9.25 6.2V2.5" />
      <path d="M4.8 10h6.4" />
    </SvgIcon>
  );
}

export function IconKey(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="5.25" cy="8" r="2.75" />
      <path d="M8 8h5.75M11.75 8v2.25M13.75 8v1.5" />
    </SvgIcon>
  );
}

export function IconEye(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M1.75 8s2.25-4 6.25-4 6.25 4 6.25 4-2.25 4-6.25 4-6.25-4-6.25-4z" />
      <circle cx="8" cy="8" r="1.75" />
    </SvgIcon>
  );
}

export function IconEyeOff(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2.25 2.25l11.5 11.5" />
      <path d="M6.75 4.2A6.6 6.6 0 018 4c4 0 6.25 4 6.25 4a11.3 11.3 0 01-2.1 2.65" />
      <path d="M4.2 5.4A11.3 11.3 0 001.75 8s2.25 4 6.25 4c1.05 0 2-.27 2.8-.7" />
    </SvgIcon>
  );
}

export function IconSliders(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="5.5" cy="4.5" r="1.25" />
      <circle cx="10.5" cy="8" r="1.25" />
      <circle cx="6.5" cy="11.5" r="1.25" />
    </SvgIcon>
  );
}

export function IconImage(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <circle cx="5.5" cy="6.25" r="1" />
      <path d="M2.75 11.5L6.5 8l2.5 2.5 1.75-1.75L13.5 11.5" />
    </SvgIcon>
  );
}

export function IconClock(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 4.75V8l2.25 1.5" />
    </SvgIcon>
  );
}

export function IconBookmark(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M4 2.5h8v11l-4-2.5-4 2.5v-11z" />
    </SvgIcon>
  );
}

export function IconLock(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2" />
    </SvgIcon>
  );
}

export function IconUnlock(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.25 7V5a2.75 2.75 0 0 1 5.15-1.35" />
    </SvgIcon>
  );
}

export function IconLink(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M6.75 9.25a3.25 3.25 0 0 0 4.6 0l1.9-1.9a3.25 3.25 0 0 0-4.6-4.6l-1.05 1.05" />
      <path d="M9.25 6.75a3.25 3.25 0 0 0-4.6 0l-1.9 1.9a3.25 3.25 0 1 0 4.6 4.6l1.05-1.05" />
    </SvgIcon>
  );
}

export function IconCornerDownRight(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M4 3v5.5a2 2 0 0 0 2 2h7" />
      <path d="M10.25 7.75 13 10.5l-2.75 2.75" />
    </SvgIcon>
  );
}

export function IconWebhook(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M8.75 2.25 4.25 8.5h3.5l-.5 5.25 4.5-6.25h-3.5l.5-5.25z" />
    </SvgIcon>
  );
}

export function IconInbox(props: IconProps) {
  return (
    <SvgIcon class={props.class}>
      <path d="M3 3.5h10l1 5.5v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V9l1-5.5z" />
      <path d="M2.25 9h3.5l1 1.75h2.5L10.25 9h3.5" />
    </SvgIcon>
  );
}
