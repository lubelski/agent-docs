import React from 'react';

export function SidebarIcon() {
  return (
    <svg width="14" height="12" viewBox="0 0 14 12" fill="none" aria-hidden="true">
      <rect x="0.75" y="0.75" width="12.5" height="10.5" rx="1.75" stroke="currentColor" strokeWidth="1.25" />
      <rect x="0.75" y="0.75" width="4.5" height="10.5" rx="1.25" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

export function DotsIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden="true">
      <circle cx="3" cy="7.5" r="1.25" fill="currentColor" />
      <circle cx="7.5" cy="7.5" r="1.25" fill="currentColor" />
      <circle cx="12" cy="7.5" r="1.25" fill="currentColor" />
    </svg>
  );
}

export function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {filled ? (
        <>
          <path
            d="M5.25 2.5H10.75L10.1 6.2L12.25 8.15V9.35H8.65V13.75L8 14.4L7.35 13.75V9.35H3.75V8.15L5.9 6.2L5.25 2.5Z"
            fill="currentColor"
          />
        </>
      ) : (
        <>
          <path
            d="M5.4 2.75H10.6L9.95 6.35L11.95 8.15V9.25H4.05V8.15L6.05 6.35L5.4 2.75Z"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path d="M8 9.25V13.75" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function ChevronDownIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M3.5 2L6.5 5L3.5 8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.25 6.25L4.75 8.75L9.75 3.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.75 2.75L9.25 9.25M9.25 2.75L2.75 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function PopoverCaret({ style }: { style?: React.CSSProperties }) {
  return (
    <svg
      className="popover-caret"
      width="16"
      height="9"
      viewBox="0 0 16 9"
      fill="none"
      style={style}
      aria-hidden="true"
    >
      <path d="M1 9L8 1.5L15 9H1Z" fill="#ffffff" />
      <path d="M1 8.5L8 1.5L15 8.5" stroke="#d5d5ce" strokeWidth="1" strokeLinecap="square" />
    </svg>
  );
}
