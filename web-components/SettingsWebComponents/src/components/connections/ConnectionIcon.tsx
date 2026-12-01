import { useState } from 'react'
import { ConnectionGlyph } from '@shared/attachments/attachmentGlyphs'
import { connectionIconSources } from '@shared/icons/connectionIcons'

interface ConnectionIconProps {
  serverUrl: string
  /** The icon Basil holds for this connection: the one the person chose, otherwise the one the server advertises. */
  iconDataUrl?: string | null
}

const PLUG_GLYPH_SIZE = 14

/** The connection's mark on a light tile, so a dark-on-transparent logo stays readable. Falls back to the plug glyph when no source exists or every source fails to load. */
export function ConnectionIcon({ serverUrl, iconDataUrl }: ConnectionIconProps) {
  const sources = connectionIconSources(serverUrl, iconDataUrl)
  return <ConnectionIconTile key={sources.join('\n')} sources={sources} />
}

function ConnectionIconTile({ sources }: { sources: readonly string[] }) {
  const [failedCount, setFailedCount] = useState(0)
  const source = sources[failedCount]
  return (
    <span className="connections-row-icon-tile" data-testid="connection-icon" aria-hidden="true">
      {source ? (
        <img className="connections-row-icon-image" src={source} alt="" onError={() => setFailedCount((count) => count + 1)} />
      ) : (
        <ConnectionGlyph size={PLUG_GLYPH_SIZE} />
      )}
    </span>
  )
}
