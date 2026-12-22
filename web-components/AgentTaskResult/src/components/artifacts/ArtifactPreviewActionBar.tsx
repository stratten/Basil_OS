import { fileManagerName } from '@shared/path/fileManagerName';
import type { DerivedAgentTaskArtifact } from './artifactDerivation';
import { canOpenLocalServerPreview, canOpenStaticLocalWebPreview } from './artifactPreviewEligibility';
import { PreviewActionButton } from './PreviewActionButton';
import {
  buildLocalServerPreview,
  buildStaticLocalWebPreview,
  openContainingFolder,
  openFile,
  openFilePreviewWindow,
  openLocalWebPreview,
} from '../../services/bridge';

interface ArtifactPreviewActionBarProps {
  artifact: DerivedAgentTaskArtifact;
  agentTaskId: string;
  rootTaskId: string;
  isCurrentFileAvailable: boolean;
}

export function ArtifactPreviewActionBar({
  artifact,
  agentTaskId,
  rootTaskId,
  isCurrentFileAvailable,
}: ArtifactPreviewActionBarProps) {
  const path = artifact.localPath;
  if (!path) return null;
  if (!isCurrentFileAvailable) {
    return <p className="tray-artifact-preview-unavailable" role="status">The task snapshot is retained, but no current file is available for {fileManagerName()} or detached-preview actions.</p>;
  }

  const canOpenStaticPreview = canOpenStaticLocalWebPreview(artifact);
  const canOpenServerPreview = canOpenLocalServerPreview(artifact);
  return (
    <div className="tray-artifact-preview-actions">
      <PreviewActionButton action="open-file" label="Open File" onClick={() => openFile(path)} />
      <PreviewActionButton action="show-in-folder" label="Show in Folder" onClick={() => openContainingFolder(path)} />
      <PreviewActionButton action="open-preview-window" label="Open Preview Window" onClick={() => openFilePreviewWindow(path, { agentTaskId, rootTaskId })} />
      {canOpenStaticPreview && (
        <PreviewActionButton
          action="open-local-web-preview"
          label="Preview static page"
          onClick={() => openLocalWebPreview(buildStaticLocalWebPreview(path, agentTaskId, artifact.artifactId, rootTaskId))}
        />
      )}
      {canOpenServerPreview && (
        <PreviewActionButton
          action="open-local-web-preview-server"
          label="Preview with local server"
          onClick={() => openLocalWebPreview(buildLocalServerPreview(path, agentTaskId, artifact.artifactId, rootTaskId))}
        />
      )}
    </div>
  );
}
