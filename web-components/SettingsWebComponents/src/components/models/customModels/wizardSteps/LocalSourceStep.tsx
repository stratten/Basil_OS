import type { LocalModelFormat } from '../types'

export type LocalSource = 'huggingface' | 'local_file'

const FORMAT_OPTIONS: { id: LocalModelFormat; title: string; description: string }[] = [
  { id: 'gguf', title: 'GGUF (llama.cpp)', description: 'A single .gguf file. Runs on any Mac.' },
  { id: 'mlx', title: 'MLX (Apple Silicon)', description: 'A folder of safetensors weights, run with MLX on Apple Silicon.' },
]

function FormatIcon({ format }: { format: LocalModelFormat }) {
  return format === 'gguf'
    ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H7V3Z" /><path d="M14 3v4h4" /></svg>
    : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h7l2 2h9v9H3V7Z" /><path d="M3 9h18" /></svg>
}

function LocalSourceIcon({ source }: { source: LocalSource }) {
  return source === 'huggingface'
    ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10M8 10l4 4 4-4M5 19h14" /></svg>
    : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h7l2 2h9v9H3V7Z" /><path d="M3 9h18" /></svg>
}

function SelectedIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="m8.5 12 2.3 2.3 4.8-5" /></svg>
}

interface LocalSourceStepProps {
  localSource: LocalSource
  localFormat: LocalModelFormat
  onFormatChange: (format: LocalModelFormat) => void
  onSelect: (source: LocalSource) => void
}

export function LocalSourceStep({ localSource, localFormat, onFormatChange, onSelect }: LocalSourceStepProps) {
  const isMlx = localFormat === 'mlx'
  return (
    <div className="custom-models-wizard-step">
      <h4 className="custom-models-wizard-step-heading">What kind of local model is it?</h4>
      <fieldset className="custom-models-handler-selector">
        <legend>Model format</legend>
        {FORMAT_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            className={localFormat === option.id ? 'custom-models-handler-option custom-models-handler-option-selected' : 'custom-models-handler-option'}
            onClick={() => onFormatChange(option.id)}
            aria-pressed={localFormat === option.id}
          >
            <span className="custom-models-handler-option-icon"><FormatIcon format={option.id} /></span>
            <span><strong>{option.title}</strong><small>{option.description}</small></span>
          </button>
        ))}
      </fieldset>

      <h4 className="custom-models-wizard-step-heading">Where is your model located?</h4>
      <div className="custom-models-selection-cards">
        <button type="button" className={localSource === 'huggingface' ? 'custom-models-selection-card custom-models-selection-card-selected' : 'custom-models-selection-card'} onClick={() => onSelect('huggingface')} aria-pressed={localSource === 'huggingface'}>
          <span className="custom-models-selection-card-icon"><LocalSourceIcon source="huggingface" /></span>
          <span className="custom-models-selection-card-content">
            <span className="custom-models-selection-card-title">Download from HuggingFace</span>
            <span className="custom-models-selection-card-subtitle">{isMlx ? 'Download a whole MLX repository, such as one from mlx-community.' : 'Browse a repository and download a GGUF file.'}</span>
          </span>
          {localSource === 'huggingface' && <span className="custom-models-selection-card-check"><SelectedIcon /></span>}
        </button>
        <button type="button" className={localSource === 'local_file' ? 'custom-models-selection-card custom-models-selection-card-selected' : 'custom-models-selection-card'} onClick={() => onSelect('local_file')} aria-pressed={localSource === 'local_file'}>
          <span className="custom-models-selection-card-icon"><LocalSourceIcon source="local_file" /></span>
          <span className="custom-models-selection-card-content">
            <span className="custom-models-selection-card-title">{isMlx ? 'Use Existing Local Folder' : 'Use Existing Local File'}</span>
            <span className="custom-models-selection-card-subtitle">{isMlx ? 'Choose an MLX model folder already on this Mac.' : 'Choose a GGUF file already on this Mac.'}</span>
          </span>
          {localSource === 'local_file' && <span className="custom-models-selection-card-check"><SelectedIcon /></span>}
        </button>
      </div>
    </div>
  )
}
