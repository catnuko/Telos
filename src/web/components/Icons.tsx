import { useId } from 'react'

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
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className,
  }
}

export function IconPlus({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

export function IconSend({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4.5 12h13M12 5.5 18.5 12 12 18.5" />
    </svg>
  )
}

export function IconStop({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function IconTask({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M9 6h10M9 12h10M9 18h10" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="2.4" />
    </svg>
  )
}

export function IconResource({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 3.5 20 8v8l-8 4.5L4 16V8l8-4.5Z" />
      <path d="M4 8l8 4.5L20 8M12 12.5V20.5" />
    </svg>
  )
}

export function IconChevron({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

export function IconCheck({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  )
}

export function IconX({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  )
}

export function IconLock({ size = 13, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="5" y="10" width="14" height="9" rx="2" />
      <path d="M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10" />
    </svg>
  )
}

export function IconTerminal({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="m7 10 2.5 2L7 14M12.5 15h4" />
    </svg>
  )
}

export function IconSpark({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.8 2.8M14.9 14.9l2.8 2.8M17.7 6.3l-2.8 2.8M9.1 14.9l-2.8 2.8" />
    </svg>
  )
}

export function IconSun({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" />
    </svg>
  )
}

export function IconMoon({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M20 14.5A8.2 8.2 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </svg>
  )
}

export function IconTrash({ size = 13, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 7h16M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7M6.5 7l.8 11.3A1.7 1.7 0 0 0 9 20h6a1.7 1.7 0 0 0 1.7-1.7L17.5 7M10 11v5M14 11v5" />
    </svg>
  )
}

export function IconDownload({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 4v10M8 10.5l4 4 4-4M5 19h14" />
    </svg>
  )
}

export function IconCopy({ size = 13, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

export function IconArrowDown({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 5v14M6.5 13.5 12 19l5.5-5.5" />
    </svg>
  )
}

export function IconPaperclip({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
    </svg>
  )
}

export function IconQr({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM18 18h3v3h-3zM18 14h3M14 19h2" />
    </svg>
  )
}

export function IconChat({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M5 18.5 3.5 21l4.2-1.2A8.5 8.5 0 1 0 5 18.5Z" />
    </svg>
  )
}

export function IconClock({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  )
}

export function IconSettings({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  )
}

export function IconMenu({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 7h16M4 12h16M4 17h11" />
    </svg>
  )
}

/** 标志性 Telos Orb 品牌徽标：暖琥珀-珊瑚光球 + 四芒星标（τέλος：目的与方向）。 */
export function TelosOrb({ size = 28, className }: IconProps) {
  const uid = useId().replace(/:/g, '')
  const orbId = `telosOrbGrad-${uid}`
  const shineId = `telosOrbShine-${uid}`
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <radialGradient id={orbId} cx="36%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#fff3de" />
          <stop offset="30%" stopColor="#f8be78" />
          <stop offset="70%" stopColor="#e27a56" />
          <stop offset="100%" stopColor="#8b3d5c" />
        </radialGradient>
        <radialGradient id={shineId} cx="34%" cy="26%" r="44%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.7" />
          <stop offset="60%" stopColor="#ffffff" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="29" stroke="#f0a868" strokeOpacity="0.28" strokeWidth="1.2" />
      <circle cx="32" cy="32" r="24" fill={`url(#${orbId})`} />
      <circle cx="32" cy="32" r="24" fill={`url(#${shineId})`} />
      <path
        d="M32 16.5 C33 26 38 31 47.5 32 C38 33 33 38 32 47.5 C31 38 26 33 16.5 32 C26 31 31 26 32 16.5 Z"
        fill="#17141d"
        fillOpacity="0.82"
      />
      <circle cx="32" cy="32" r="2.8" fill="#fff4e3" />
    </svg>
  )
}

export function IconDeer({ size = 22, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path
        d="M12 21v-6.2M12 14.8c-1.1-2.6-3-4.2-5.4-4.7M12 14.8c1.1-2.6 3-4.2 5.4-4.7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M6.6 10.1C4.9 8.4 4.4 6.2 5.2 4.2c1.6.7 2.6 2 2.9 3.7M17.4 10.1c1.7-1.7 2.2-3.9 1.4-5.9-1.6.7-2.6 2-2.9 3.7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.6" r="1.6" fill="currentColor" stroke="none" opacity="0.9" />
    </svg>
  )
}
