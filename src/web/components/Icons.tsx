interface IconProps {
  size?: number
  className?: string
}

function base(size: number, className?: string) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
    className,
  }
}

export function IconPlus({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

export function IconSend({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </svg>
  )
}

export function IconStop({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** SF Symbol `checkmark.square` (hollow outline for 事务 tab) */
export function IconAffair({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5.1" />
    </svg>
  )
}

export function IconTask({ size = 20, className }: IconProps) {
  return <IconAffair size={size} className={className} />
}

/** SF Symbol `square.grid.2x2` (hollow outline for 空间 tab) */
export function IconSpaces({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </svg>
  )
}

/** SF Symbol `gearshape` (hollow outline for 设置 tab) */
export function IconGear({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}

export function IconSearch({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.8-3.8" />
    </svg>
  )
}

export function IconSquareCompose({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M11 4H5.5A2.5 2.5 0 0 0 3 6.5v12A2.5 2.5 0 0 0 5.5 21h12a2.5 2.5 0 0 0 2.5-2.5V13" />
      <path d="M18.4 2.6a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z" />
    </svg>
  )
}

export function IconSidebar({ size = 19, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9 4v16" />
    </svg>
  )
}

export function IconSliders({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 6h16M4 12h16M4 18h16" />
      <circle cx="9" cy="6" r="2" fill="var(--bg)" />
      <circle cx="15" cy="12" r="2" fill="var(--bg)" />
      <circle cx="10" cy="18" r="2" fill="var(--bg)" />
    </svg>
  )
}

export function IconBell({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 8.5-3 8.5h18S18 15 18 8" />
      <path d="M13.73 20a2 2 0 0 1-3.46 0" />
    </svg>
  )
}

export function IconGlobe({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a14.5 14.5 0 0 1 0 18 14.5 14.5 0 0 1 0-18" />
    </svg>
  )
}

export function IconHeart({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M19.5 12.6 12 20l-7.5-7.4A5 5 0 1 1 12 6a5 5 0 1 1 7.5 6.6z" />
    </svg>
  )
}

export function IconImage({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="8.5" cy="9" r="1.5" />
      <path d="m21 15-5-5L5 20" />
    </svg>
  )
}

export function IconFolder({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M22 18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 2.5h9a2 2 0 0 1 2 2z" />
    </svg>
  )
}

export function IconArrowUpRight({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M7 17 17 7M8 7h9v9" />
    </svg>
  )
}

export function IconHistory({ size = 17, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  )
}

export function IconWand({ size = 17, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m15 4-1 2.5L11.5 7.5 14 8.5 15 11l1-2.5 2.5-1-2.5-1z" />
      <path d="m4 20 9.5-9.5" />
      <path d="m19 14-.6 1.4-1.4.6 1.4.6.6 1.4.6-1.4 1.4-.6-1.4-.6z" />
    </svg>
  )
}

export function IconTextSize({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M3 7V5h12v2M9 5v14M7 19h4" />
      <path d="M15 12h6M18 12v7" />
    </svg>
  )
}

export function IconCalendar({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3" y="4.5" width="18" height="16.5" rx="3" />
      <path d="M8 2.5v4M16 2.5v4M3 9.5h18" />
    </svg>
  )
}

export function IconHand({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4" />
      <path d="M15 10V4.5a1.5 1.5 0 0 0-3 0V10" />
      <path d="M12 9.5V5.5a1.5 1.5 0 0 0-3 0V12" />
      <path d="M9 11V8a1.5 1.5 0 0 0-3 0v6a6 6 0 0 0 12 0v-3z" />
    </svg>
  )
}

export function IconListBullet({ size = 19, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function IconClipboard({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.5V3a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1.5" />
      <path d="M9 10h6" />
      <path d="M9 14h6" />
      <path d="M9 18h4" />
    </svg>
  )
}

export function IconResource({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <path d="M3.3 7 12 12l8.7-5" />
      <path d="M12 22V12" />
    </svg>
  )
}

export function IconChevron({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

export function IconChevronLeft({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  )
}

export function IconCheck({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

export function IconCheckCircle({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.2 2.4 2.4 4.6-5" />
    </svg>
  )
}

export function IconAlert({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5" />
      <path d="M12 16.2h.01" />
    </svg>
  )
}

export function IconMinusCircle({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12h8" />
    </svg>
  )
}

export function IconSpinner({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M21 12a9 9 0 1 1-6.2-8.56" />
    </svg>
  )
}

export function IconX({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  )
}

export function IconLock({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  )
}

export function IconTerminal({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m5 7 5 5-5 5" />
      <path d="M12 19h7" />
    </svg>
  )
}

export function IconSpark({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="m19 15.5.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    </svg>
  )
}

export function IconSun({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2m-7.1-17.1 1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4" />
    </svg>
  )
}

export function IconMoon({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />
    </svg>
  )
}

export function IconTrash({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  )
}

export function IconDownload({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 3v12m0 0-4-4m4 4 4-4M4 19h16" />
    </svg>
  )
}

export function IconCopy({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

export function IconArrowDown({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 5v14m0 0-6-6m6 6 6-6" />
    </svg>
  )
}

export function IconPaperclip({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  )
}

export function IconSmartphone({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="7" y="2" width="10" height="20" rx="2" />
      <path d="M11 18h2" />
    </svg>
  )
}

export function IconQr({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 19h2M19 14v2" />
    </svg>
  )
}

/** SF Symbol `bubble.left` (hollow outline for 主聊 tab) */
export function IconChat({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8z" />
    </svg>
  )
}

export function IconClock({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  )
}

export function IconSettings({ size = 20, className }: IconProps) {
  return <IconGear size={size} className={className} />
}

export function IconMenu({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  )
}

export function IconEqualMenu({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  )
}

export function IconMore({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      <circle cx="19" cy="12" r="1.5" fill="currentColor" />
      <circle cx="5" cy="12" r="1.5" fill="currentColor" />
    </svg>
  )
}

export function IconEditPen({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  )
}

export function IconCompose({ size = 18, className }: IconProps) {
  return <IconSquareCompose size={size} className={className} />
}

export function IconShield({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

export function IconShieldCheck({ size = 20, className }: IconProps) {
  return <IconShield size={size} className={className} />
}

export function IconMonitor({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="2" y="4" width="20" height="13" rx="2.5" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  )
}

export function IconFingerprint({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M2 12C2 6.5 6.5 2 12 2a10 10 0 0 1 8 4" />
      <path d="M5 19.5C5.5 18 6 15 6 12c0-3.3 2.7-6 6-6 1.8 0 3.4.8 4.5 2" />
      <path d="M12 10a2 2 0 0 0-2 2c0 3-.6 6-1.8 8.5" />
      <path d="M14 12c0 2.5-.4 5.2-1.2 8" />
      <path d="M18 12c0 2-.3 4.2-1 6.5" />
      <path d="M22 12c0 1.2-.1 2.4-.4 3.5" />
    </svg>
  )
}

export function IconShare({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </svg>
  )
}

export function IconRefresh({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  )
}

export function IconPlay({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M7 4.5v15l12-7.5z" />
    </svg>
  )
}

export function IconBook({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  )
}

export function IconPlug({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 22v-5M9 8V2M15 8V2" />
      <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />
    </svg>
  )
}

export function IconCpu({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="5" y="5" width="14" height="14" rx="2" />
      <rect x="9" y="9" width="6" height="6" />
      <path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
    </svg>
  )
}

export function IconInfo({ size = 18, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-5M12 8h.01" />
    </svg>
  )
}

export function IconExpandDiag({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  )
}

export function IconBolt({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M13 2 3 14h9l-1 8 10-12h-9z" />
    </svg>
  )
}

export function TelosOrb({ size = 22, className }: IconProps) {
  return (
    <img
      src="/mascot/avatar.webp"
      alt=""
      width={size}
      height={size}
      className={className}
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        objectFit: 'cover',
        display: 'block',
        flexShrink: 0,
      }}
    />
  )
}

export function IconDeer({ size = 22, className }: IconProps) {
  return <TelosOrb size={size} className={className} />
}

export function IconUser({ size = 20, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="8" r="3.8" />
      <path d="M5 19.5c1.5-3.4 4.1-5 7-5s5.5 1.6 7 5" />
    </svg>
  )
}

/** Semantic icon resolver matching iOS `TelosIconResolver` for Spaces, Resources, and GenUI cards */
export function TelosSemanticIcon({ name, size = 20, className }: { name?: string | null; size?: number; className?: string }) {
  const key = (name ?? '').toLowerCase()
  if (key.includes('check') || key.includes('habit') || key.includes('task') || key.includes('todo')) {
    return <IconAffair size={size} className={className} />
  }
  if (key.includes('calendar') || key.includes('date')) {
    return <IconCalendar size={size} className={className} />
  }
  if (key.includes('clock') || key.includes('schedule') || key.includes('timer')) {
    return <IconClock size={size} className={className} />
  }
  if (key.includes('globe') || key.includes('browser') || key.includes('web') || key.includes('safari') || key.includes('earth')) {
    return <IconGlobe size={size} className={className} />
  }
  if (key.includes('terminal') || key.includes('code') || key.includes('bash') || key.includes('chevron.left.forwardslash')) {
    return <IconTerminal size={size} className={className} />
  }
  if (key.includes('plug') || key.includes('mcp') || key.includes('connector')) {
    return <IconPlug size={size} className={className} />
  }
  if (key.includes('cpu') || key.includes('model') || key.includes('brain')) {
    return <IconCpu size={size} className={className} />
  }
  if (key.includes('lock') || key.includes('key') || key.includes('secret') || key.includes('shield')) {
    return <IconLock size={size} className={className} />
  }
  if (key.includes('book') || key.includes('doc') || key.includes('wiki')) {
    return <IconBook size={size} className={className} />
  }
  if (key.includes('heart') || key.includes('soul')) {
    return <IconHeart size={size} className={className} />
  }
  if (key.includes('bell') || key.includes('notice') || key.includes('alert')) {
    return <IconBell size={size} className={className} />
  }
  if (key.includes('user') || key.includes('person')) {
    return <IconUser size={size} className={className} />
  }
  if (key.includes('chat') || key.includes('bubble')) {
    return <IconChat size={size} className={className} />
  }
  if (key.includes('bolt') || key.includes('flash')) {
    return <IconBolt size={size} className={className} />
  }
  if (key.includes('monitor') || key.includes('desktop') || key.includes('device') || key.includes('server')) {
    return <IconMonitor size={size} className={className} />
  }
  if (key.includes('space') || key.includes('grid') || key.includes('app')) {
    return <IconSpaces size={size} className={className} />
  }
  if (key.includes('spark') || key.includes('star') || key.includes('wand')) {
    return <IconSpark size={size} className={className} />
  }
  return <IconResource size={size} className={className} />
}
