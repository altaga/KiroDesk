import type { ReactNode } from "react";

/** Small stroke icons (16px grid, 1.5 stroke). Decorative: callers label the control, not the icon. */
function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const PlusIcon = () => (
  <Svg>
    <path d="M8 3v10M3 8h10" />
  </Svg>
);

export const PinIcon = () => (
  <Svg>
    <path d="M9.5 2.5 13.5 6.5 11 7l-2 2 .5 2.5-1 1-2.5-2.5L3 13.5l-.5-.5 3-3L3 7.5l1-1L6.5 7l2-2z" />
  </Svg>
);

export const PencilIcon = () => (
  <Svg>
    <path d="M10.5 3.5 12.5 5.5 5.5 12.5l-3 .5.5-3z" />
  </Svg>
);

export const TrashIcon = () => (
  <Svg>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8" />
  </Svg>
);

export const SidebarIcon = () => (
  <Svg>
    <rect x="2" y="3" width="12" height="10" rx="2" />
    <path d="M6 3v10" />
  </Svg>
);

export const InspectorIcon = () => (
  <Svg>
    <rect x="2" y="3" width="12" height="10" rx="2" />
    <path d="M10 3v10" />
  </Svg>
);

export const SendIcon = () => (
  <Svg>
    <path d="M8 13V3M4 7l4-4 4 4" />
  </Svg>
);

export const StopIcon = () => (
  <Svg>
    <rect x="4" y="4" width="8" height="8" rx="1.5" />
  </Svg>
);

export const ChevronIcon = () => (
  <Svg>
    <path d="M6 4l4 4-4 4" />
  </Svg>
);

export const CloseIcon = () => (
  <Svg>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Svg>
);

export const SparkIcon = () => (
  <Svg>
    <path d="M8 2v4M8 10v4M2 8h4M10 8h4" />
  </Svg>
);

export const ChatIcon = () => (
  <Svg>
    <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11h.5" />
  </Svg>
);

export const AgentIcon = () => (
  <Svg>
    <rect x="3.5" y="5" width="9" height="7.5" rx="2" />
    <path d="M8 2.5V5M6.2 8.6h.01M9.8 8.6h.01M6.5 10.6h3" />
  </Svg>
);

export const FileIcon = () => (
  <Svg>
    <path d="M9 2.5H5A1.5 1.5 0 0 0 3.5 4v8A1.5 1.5 0 0 0 5 13.5h6a1.5 1.5 0 0 0 1.5-1.5V6Z" />
    <path d="M9 2.5V6h3.5M5.8 9h4.4M5.8 11h2.8" />
  </Svg>
);

export const PlugIcon = () => (
  <Svg>
    <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.2A3.5 3.5 0 0 1 8 11.2a3.5 3.5 0 0 1-3.5-3.5Z" />
    <path d="M8 11.2v2.3" />
  </Svg>
);

export const MemoryIcon = () => (
  <Svg>
    <path d="M5.5 13V3.5A1 1 0 0 1 6.5 2.5h3a1 1 0 0 1 1 1V13L8 11.2Z" />
  </Svg>
);

export const FlowIcon = () => (
  <Svg>
    <circle cx="4" cy="4" r="1.6" />
    <circle cx="12" cy="8" r="1.6" />
    <circle cx="4" cy="12" r="1.6" />
    <path d="M5.6 4h2.2a2 2 0 0 1 2 2v.4M5.6 12h2.2a2 2 0 0 0 2-2v-.4" />
  </Svg>
);

export const ShieldIcon = () => (
  <Svg>
    <path d="M8 2.5 12.5 4v3.6c0 2.8-1.9 4.9-4.5 5.9-2.6-1-4.5-3.1-4.5-5.9V4Z" />
    <path d="m6.2 8 1.3 1.3L10 6.8" />
  </Svg>
);

export const BookIcon = () => (
  <Svg>
    <path d="M3 3.5h3.5A1.5 1.5 0 0 1 8 5v8a1.5 1.5 0 0 0-1.5-1.5H3ZM13 3.5H9.5A1.5 1.5 0 0 0 8 5v8a1.5 1.5 0 0 1 1.5-1.5H13Z" />
  </Svg>
);

export const BoardIcon = () => (
  <Svg>
    <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
    <rect x="6" y="6" width="4" height="4" rx=".5" />
    <path d="M6 1.8v1.7M10 1.8v1.7M6 12.5v1.7M10 12.5v1.7M1.8 6h1.7M1.8 10h1.7M12.5 6h1.7M12.5 10h1.7" />
  </Svg>
);

export const SearchIcon = () => (
  <Svg>
    <circle cx="7" cy="7" r="4" />
    <path d="m10 10 3 3" />
  </Svg>
);

export const CopyIcon = () => (
  <Svg>
    <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
    <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
  </Svg>
);

export const CheckIcon = () => (
  <Svg>
    <path d="m3.5 8.5 3 3 6-7" />
  </Svg>
);

export const UsersIcon = () => (
  <Svg>
    <circle cx="6" cy="6" r="2.3" />
    <path d="M2.5 13a3.5 3.5 0 0 1 7 0M10.5 3.9a2.3 2.3 0 0 1 0 4.3M11.3 9.6A3.5 3.5 0 0 1 13.5 13" />
  </Svg>
);

export const UserIcon = () => (
  <Svg>
    <circle cx="8" cy="5.5" r="2.5" />
    <path d="M3.5 13.5a4.5 4.5 0 0 1 9 0" />
  </Svg>
);

export const LogoutIcon = () => (
  <Svg>
    <path d="M6.5 13.5h-2A1.5 1.5 0 0 1 3 12V4a1.5 1.5 0 0 1 1.5-1.5h2M10 11l3-3-3-3M13 8H6.5" />
  </Svg>
);

export const ThermoIcon = () => (
  <Svg>
    <path d="M6.5 9.3V3.5a1.5 1.5 0 0 1 3 0v5.8a2.8 2.8 0 1 1-3 0Z" />
  </Svg>
);

export const CpuIcon = () => (
  <Svg>
    <rect x="4" y="4" width="8" height="8" rx="1.5" />
    <path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2" />
  </Svg>
);

export const DiskIcon = () => (
  <Svg>
    <ellipse cx="8" cy="4.5" rx="4.5" ry="1.8" />
    <path d="M3.5 4.5v7c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8v-7M3.5 8c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8" />
  </Svg>
);

export const SpecIcon = () => (
  <Svg>
    <path d="m3 4.5 1 1 2-2M3 9.5l1 1 2-2M8.5 4.5H13M8.5 9.5H13M3.5 13H13" />
  </Svg>
);

export const ArrowRightIcon = () => (
  <Svg>
    <path d="M3 8h10M9 4l4 4-4 4" />
  </Svg>
);

export const LockIcon = () => (
  <Svg>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2M8 9.6v1.4" />
  </Svg>
);

export const PhoneIcon = () => (
  <Svg>
    <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.8" />
    <path d="M7.2 11.9h1.6" />
  </Svg>
);
