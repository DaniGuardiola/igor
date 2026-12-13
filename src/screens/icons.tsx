import {
  Bot,
  Brain,
  Calendar,
  CalendarClock,
  Car,
  CheckSquare,
  Cloud,
  CreditCard,
  Eye,
  FileText,
  Folder,
  Globe,
  HardDrive,
  Inbox,
  KeyRound,
  Landmark,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  MessagesSquare,
  Mic,
  Monitor,
  Phone,
  Plug,
  Search,
  Send,
  Smartphone,
  Sparkles,
  Terminal,
  Wallet,
  Wrench,
} from '@ui/icons'
import type { ToolKind } from '@shared/tool-labels'
import { Icon, Image, type IconType } from '@ui'

// Connector icons arrive as lucide names; keep a curated map instead of pulling every icon into the bundle.
const BY_NAME: Record<string, IconType> = {
  mail: Mail,
  inbox: Inbox,
  calendar: Calendar,
  'calendar-clock': CalendarClock,
  'hard-drive': HardDrive,
  folder: Folder,
  cloud: Cloud,
  'key-round': KeyRound,
  key: KeyRound,
  lock: Lock,
  'message-circle': MessageCircle,
  'messages-square': MessagesSquare,
  landmark: Landmark,
  wallet: Wallet,
  'credit-card': CreditCard,
  'map-pin': MapPin,
  smartphone: Smartphone,
  phone: Phone,
  mic: Mic,
  monitor: Monitor,
  globe: Globe,
  search: Search,
  terminal: Terminal,
  send: Send,
  car: Car,
  'file-text': FileText,
  bot: Bot,
  sparkles: Sparkles,
  plug: Plug,
}

/** its logo (an address), or one of the icons above */
export function ConnectorIcon({ name, className }: { name: string | null; className?: string }) {
  if (name?.startsWith('/')) return <Image src={name} className={className} />
  const key = (name ?? '')
    .replace(/Icon$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
  return <Icon of={BY_NAME[key] ?? Plug} className={className} />
}

const BY_KIND: Record<ToolKind, IconType> = {
  files: FileText,
  web: Globe,
  computer: Monitor,
  memory: Brain,
  schedule: CalendarClock,
  todo: CheckSquare,
  message: Send,
  agent: Bot,
  other: Wrench,
}

export function ToolIcon({ kind, className }: { kind: ToolKind; className?: string }) {
  return <Icon of={BY_KIND[kind] ?? Eye} className={className} />
}
