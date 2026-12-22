import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal'
import './appearance-color-picker-popover.css'

export interface NormalizedRgbColor {
  red: number
  green: number
  blue: number
}

export interface AppearanceColorPickerPopoverProps {
  isOpen: boolean
  anchorRef: RefObject<HTMLElement | null>
  title: string
  red: number
  green: number
  blue: number
  onChange: (color: NormalizedRgbColor) => void
  onClose: () => void
}

interface HsvColor {
  h: number
  s: number
  v: number
}

const CURATED_PRESETS: ReadonlyArray<{ name: string; hex: string; rgb: NormalizedRgbColor }> = [
  { name: 'Duke Blue', hex: '#003087', rgb: { red: 0, green: 0x30 / 255, blue: 0x87 / 255 } },
  { name: 'Slate Ink', hex: '#121A3A', rgb: { red: 0x12 / 255, green: 0x1a / 255, blue: 0x3a / 255 } },
  { name: 'Forest Pine', hex: '#14452F', rgb: { red: 0x14 / 255, green: 0x45 / 255, blue: 0x2f / 255 } },
  { name: 'Obsidian', hex: '#0E1117', rgb: { red: 0x0e / 255, green: 0x11 / 255, blue: 0x17 / 255 } },
  { name: 'Paper White', hex: '#FFFFFF', rgb: { red: 1, green: 1, blue: 1 } },
]

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function rgbToHex(red: number, green: number, blue: number): string {
  const ch = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')
  return `#${ch(red)}${ch(green)}${ch(blue)}`.toUpperCase()
}

function parseHexColor(raw: string): NormalizedRgbColor | null {
  const cleaned = raw.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null
  return {
    red: Number.parseInt(cleaned.slice(0, 2), 16) / 255,
    green: Number.parseInt(cleaned.slice(2, 4), 16) / 255,
    blue: Number.parseInt(cleaned.slice(4, 6), 16) / 255,
  }
}

function rgbToHsv(red: number, green: number, blue: number): HsvColor {
  const r = clamp01(red)
  const g = clamp01(green)
  const b = clamp01(blue)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  if (h < 0) h += 360
  const s = max === 0 ? 0 : d / max
  return { h, s, v: max }
}

function hsvToRgb(h: number, s: number, v: number): NormalizedRgbColor {
  const hue = ((h % 360) + 360) % 360
  const sat = clamp01(s)
  const val = clamp01(v)
  const c = val * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = val - c
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) [r, g, b] = [c, x, 0]
  else if (hue < 120) [r, g, b] = [x, c, 0]
  else if (hue < 180) [r, g, b] = [0, c, x]
  else if (hue < 240) [r, g, b] = [0, x, c]
  else if (hue < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return { red: r + m, green: g + m, blue: b + m }
}

export function AppearanceColorPickerPopover({
  isOpen,
  anchorRef,
  title,
  red,
  green,
  blue,
  onChange,
  onClose,
}: AppearanceColorPickerPopoverProps) {
  const [hsv, setHsv] = useState<HsvColor>(() => rgbToHsv(red, green, blue))
  const [hexDraft, setHexDraft] = useState<string>(() => rgbToHex(red, green, blue))
  const svSurfaceRef = useRef<HTMLDivElement | null>(null)
  const draggingRef = useRef(false)

  const currentHex = rgbToHex(red, green, blue)
  const r255 = Math.round(clamp01(red) * 255)
  const g255 = Math.round(clamp01(green) * 255)
  const b255 = Math.round(clamp01(blue) * 255)

  useEffect(() => {
    setHexDraft(currentHex)
    const next = rgbToHsv(red, green, blue)
    setHsv((prev) => ({
      h: next.s === 0 ? prev.h : next.h,
      s: next.s,
      v: next.v,
    }))
  }, [red, green, blue, currentHex])

  const emitHsv = (next: HsvColor) => {
    setHsv(next)
    const rgb = hsvToRgb(next.h, next.s, next.v)
    setHexDraft(rgbToHex(rgb.red, rgb.green, rgb.blue))
    onChange(rgb)
  }

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const surface = svSurfaceRef.current
    if (!surface) return
    const rect = surface.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const s = clamp01((clientX - rect.left) / rect.width)
    const v = clamp01(1 - (clientY - rect.top) / rect.height)
    emitHsv({ h: hsv.h, s, v })
  }

  const handleSvPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Ignore capture errors in synthetic test environments.
      }
    }
    updateSvFromPointer(event.clientX, event.clientY)
  }

  const handleSvPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    updateSvFromPointer(event.clientX, event.clientY)
  }

  const handleSvPointerUp = () => {
    draggingRef.current = false
  }

  const handleSvKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      emitHsv({ ...hsv, s: clamp01(hsv.s + step) })
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      emitHsv({ ...hsv, s: clamp01(hsv.s - step) })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      emitHsv({ ...hsv, v: clamp01(hsv.v + step) })
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      emitHsv({ ...hsv, v: clamp01(hsv.v - step) })
    }
  }

  const commitHexDraft = (raw: string) => {
    const parsed = parseHexColor(raw)
    if (!parsed) {
      setHexDraft(currentHex)
      return
    }
    setHexDraft(rgbToHex(parsed.red, parsed.green, parsed.blue))
    onChange(parsed)
  }

  const handleChannelChange = (channel: 'red' | 'green' | 'blue', raw: string) => {
    const parsed = Number.parseInt(raw, 10)
    if (Number.isNaN(parsed)) return
    const normalized = Math.min(255, Math.max(0, parsed)) / 255
    onChange({
      red: channel === 'red' ? normalized : clamp01(red),
      green: channel === 'green' ? normalized : clamp01(green),
      blue: channel === 'blue' ? normalized : clamp01(blue),
    })
  }

  return (
    <AnchoredPopoverModal
      isOpen={isOpen}
      anchorRef={anchorRef}
      title={title}
      width={300}
      preferredPlacement="below"
      onClose={onClose}
    >
      <div className="appearance-color-picker">
        <div
          ref={svSurfaceRef}
          className="appearance-color-picker-sv"
          role="slider"
          tabIndex={0}
          aria-label="Color saturation and brightness"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(hsv.s * 100)}
          style={{ backgroundColor: `hsl(${Math.round(hsv.h)}, 100%, 50%)` }}
          onPointerDown={handleSvPointerDown}
          onPointerMove={handleSvPointerMove}
          onPointerUp={handleSvPointerUp}
          onPointerCancel={handleSvPointerUp}
          onKeyDown={handleSvKeyDown}
        >
          <div className="appearance-color-picker-sv-white" />
          <div className="appearance-color-picker-sv-black" />
          <div
            className="appearance-color-picker-sv-thumb"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
          />
        </div>

        <div className="appearance-color-picker-hue-row">
          <div
            className="appearance-color-picker-swatch-preview"
            aria-hidden="true"
            style={{ backgroundColor: currentHex }}
          />
          <input
            type="range"
            min={0}
            max={360}
            value={Math.round(hsv.h)}
            aria-label="Hue"
            className="appearance-color-picker-hue"
            onChange={(event) => emitHsv({ ...hsv, h: Number(event.target.value) })}
          />
        </div>

        <div className="appearance-color-picker-inputs">
          <label className="appearance-color-picker-field">
            <span>Hex</span>
            <input
              type="text"
              aria-label="Hex color"
              value={hexDraft}
              onChange={(event) => {
                const value = event.target.value
                setHexDraft(value)
                const parsed = parseHexColor(value)
                if (parsed) onChange(parsed)
              }}
              onBlur={() => commitHexDraft(hexDraft)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitHexDraft(hexDraft)
                }
              }}
            />
          </label>
          <label className="appearance-color-picker-field">
            <span>R</span>
            <input
              type="number"
              min={0}
              max={255}
              aria-label="Red channel"
              value={r255}
              onChange={(event) => handleChannelChange('red', event.target.value)}
            />
          </label>
          <label className="appearance-color-picker-field">
            <span>G</span>
            <input
              type="number"
              min={0}
              max={255}
              aria-label="Green channel"
              value={g255}
              onChange={(event) => handleChannelChange('green', event.target.value)}
            />
          </label>
          <label className="appearance-color-picker-field">
            <span>B</span>
            <input
              type="number"
              min={0}
              max={255}
              aria-label="Blue channel"
              value={b255}
              onChange={(event) => handleChannelChange('blue', event.target.value)}
            />
          </label>
        </div>

        <div className="appearance-color-picker-presets">
          <span className="appearance-color-picker-presets-label">Presets</span>
          <div className="appearance-color-picker-preset-list">
            {CURATED_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                className="appearance-color-picker-preset"
                aria-label={preset.name}
                title={`${preset.name} (${preset.hex})`}
                style={{ backgroundColor: preset.hex }}
                onClick={() => onChange(preset.rgb)}
              />
            ))}
          </div>
        </div>
      </div>
    </AnchoredPopoverModal>
  )
}
