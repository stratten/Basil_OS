// Mirrors backend/src/api/services/setup_assistant/express/models.py.

export type ComfortLevel = 'cautious' | 'balanced' | 'all_in'
export type ExpressItemGroup = 'downloads' | 'learning' | 'background' | 'hotkeys'
export type ExpressItemOutcome = 'started' | 'applied' | 'skipped' | 'failed'
export type ReceiptState = 'on' | 'partial' | 'off'

export interface ExpressDevice {
  total_ram_gb: number
  memory_tier: string
  chip_label: string | null
  is_apple_silicon: boolean
  free_disk_gb: number | null
  summary: string
}

export interface ExpressPreflightCheck {
  id: 'disk' | 'network'
  ok: boolean
  message: string
}

export interface ExpressItem {
  id: string
  group: ExpressItemGroup
  title: string
  summary: string
  caution: string | null
  comfort: ComfortLevel
  stays_on_this_mac: boolean
  permissions: string[]
  model_id: string | null
  model_name: string | null
  download_size_gb: number | null
  native: boolean
  already_done: boolean
  unavailable_reason: string | null
  selected: boolean
  /** False means the plan offers this item but the review starts it unticked, so it runs only if the person ticks it. */
  default_ticked: boolean
}

/** A cloud route that already runs the assistant, in the terms the model-access route selects. `label` reads naturally after "keep thinking with", for example "Basil Cloud" or "your Anthropic key". */
export interface ExistingCloudRoute {
  mode: 'provider_key' | 'basil_cloud'
  provider: string | null
  label: string
}

export interface ExpressPlan {
  comfort: ComfortLevel
  device: ExpressDevice
  preflight: ExpressPreflightCheck[]
  items: ExpressItem[]
  notes: string[]
  thinking_model_available: boolean
  /** The cloud route that already runs the assistant, or null when it uses local models only. Express keeps it. Absent from an older backend. */
  existing_cloud_route?: ExistingCloudRoute | null
  /** Plain advice that an API model suits this Mac better, or null when a local model fits. Absent from an older backend. */
  cloud_advisory?: string | null
}

export interface ExpressItemResult {
  id: string
  outcome: ExpressItemOutcome
  message: string
}

export interface ExpressApplyResult {
  comfort: ComfortLevel
  results: ExpressItemResult[]
  thinking_model_id: string | null
  /** The cloud route that already runs the assistant, so setup keeps it instead of switching to the local thinking model. Null or absent when the assistant uses local models only, and from an older backend. */
  existing_route?: ExistingCloudRoute | null
}

export interface ReceiptItem {
  id: string
  group: ExpressItemGroup
  title: string
  state: ReceiptState
  detail: string
  where_to_change: string
}

export interface SetupReceipt {
  items: ReceiptItem[]
}

export const THINKING_ITEM_ID = 'download_thinking_model'
