import type { HFModelMetadataSummary } from '../../../../types'
import type { HFFileOption, LocalModelFormat } from '../types'

function RepositorySearchIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="5.5" /><path d="m15 15 4 4" /></svg>
}

interface HuggingFaceStepProps {
  url: string
  onUrlChange: (url: string) => void
  onProbe: () => void
  isProbing: boolean
  probeError: string | null
  ggufFiles: HFFileOption[]
  modelMetadata: HFModelMetadataSummary | null
  selectedFile: string | null
  onSelectFile: (filename: string) => void
  isFetchingMetadata: boolean
  metadataError: string | null
  localFormat: LocalModelFormat
  /** The repository that the last search found, or null before a search succeeds. */
  probedRepoId: string | null
  /** True when the searched repository can be downloaded whole and run with MLX. */
  isMlxRepo: boolean
  mlxSizeHuman: string | null
  onUseMlxRepo: () => void
}

export function HuggingFaceStep({
  url, onUrlChange, onProbe, isProbing, probeError, ggufFiles, modelMetadata,
  selectedFile, onSelectFile, isFetchingMetadata, metadataError,
  localFormat, probedRepoId, isMlxRepo, mlxSizeHuman, onUseMlxRepo,
}: HuggingFaceStepProps) {
  const isMlx = localFormat === 'mlx'
  const hasSearched = probedRepoId !== null && !isProbing
  return (
    <div className="custom-models-wizard-step">
      <h4 className="custom-models-wizard-step-heading">HuggingFace Repository</h4>
      <p className="custom-models-wizard-step-introduction">
        {isMlx
          ? 'Enter a repository URL or owner/repository ID for an MLX model. Basil downloads the whole repository.'
          : 'Enter a repository URL or owner/repository ID, then choose the GGUF file to download.'}
      </p>
      <div className="custom-models-form-field">
        <label className="custom-models-form-field-label" htmlFor="custom-models-hf-url">Repository URL or ID</label>
        <div className="custom-models-hf-url-row">
          <input
            id="custom-models-hf-url"
            type="text"
            value={url}
            placeholder={isMlx ? 'e.g. mlx-community/Qwen3-8B-4bit' : 'e.g. TheBloke/Llama-2-7B-GGUF'}
            onChange={(event) => onUrlChange(event.target.value)}
          />
          <button type="button" className="custom-models-action-button custom-models-hf-search-button" onClick={onProbe} disabled={!url.trim() || isProbing}>
            <RepositorySearchIcon />
            {isProbing ? 'Searching...' : 'Search'}
          </button>
        </div>
        <p className="custom-models-form-field-hint">
          {isMlx ? 'For example: mlx-community/Qwen3-8B-4bit or a full HuggingFace URL.' : 'For example: TheBloke/Llama-2-7B-GGUF or a full HuggingFace URL.'}
        </p>
      </div>

      {probeError && <p className="custom-models-error-text" role="alert">{probeError}</p>}

      {isMlx && hasSearched && isMlxRepo && (
        <div className="custom-models-hf-file-list" role="group" aria-label="MLX repository">
          <div className="custom-models-hf-file-list-header">
            <p className="custom-models-hf-file-list-heading">MLX model repository</p>
            <span>{mlxSizeHuman ?? 'Size unavailable'}</span>
          </div>
          <p className="custom-models-form-field-hint">{probedRepoId} has the configuration and weight files MLX needs. Basil downloads all of them into its models folder.</p>
          <button type="button" className="custom-models-action-button custom-models-primary-button" onClick={onUseMlxRepo} disabled={isFetchingMetadata}>
            Use this repository
          </button>
        </div>
      )}
      {isMlx && hasSearched && !isMlxRepo && !probeError && (
        <p className="custom-models-error-text" role="alert">This repository does not look like an MLX model. An MLX repository has a config.json and .safetensors weight files, and no .gguf files.</p>
      )}
      {!isMlx && hasSearched && ggufFiles.length === 0 && !probeError && (
        <p className="custom-models-error-text" role="alert">
          {isMlxRepo
            ? 'This repository holds an MLX model, not GGUF files. Go back and choose the MLX format to use it.'
            : 'No GGUF files were found in this repository.'}
        </p>
      )}

      {!isMlx && ggufFiles.length > 0 && (
        <div className="custom-models-hf-file-list" role="radiogroup" aria-label="GGUF files">
          <div className="custom-models-hf-file-list-header">
            <p className="custom-models-hf-file-list-heading">Available GGUF files</p>
            <span>{ggufFiles.length} found</span>
          </div>
          {ggufFiles.map((file) => (
            <label key={file.name} className={selectedFile === file.name ? 'custom-models-hf-file-option custom-models-hf-file-option-selected' : 'custom-models-hf-file-option'}>
              <input type="radio" name="hf-gguf-file" checked={selectedFile === file.name} onChange={() => onSelectFile(file.name)} />
              <span className="custom-models-hf-file-content">
                <strong className="custom-models-hf-file-name">{file.name}</strong>
                <span className="custom-models-hf-file-size">{file.sizeHuman ?? 'Size unavailable'}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      {isFetchingMetadata && <p className="custom-models-status" role="status">Extracting model metadata...</p>}
      {metadataError && <p className="custom-models-error-text" role="alert">{metadataError}</p>}

      {modelMetadata && !isFetchingMetadata && (!isMlx || isMlxRepo) && (
        <div className="custom-models-metadata-preview">
          {modelMetadata.architecture && <span>Architecture: {modelMetadata.architecture}</span>}
          {modelMetadata.contextWindow && <span>Context: {modelMetadata.contextWindow.toLocaleString()} tokens</span>}
        </div>
      )}
    </div>
  )
}
