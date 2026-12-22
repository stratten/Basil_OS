import React from 'react';
import ReactDOM from 'react-dom/client';
import MeetingAnalysisApp from '../MeetingAnalysisApp';
import '../styles/meeting-analysis.css';
import '../styles/meeting-proposal-motion.css';
import '../styles/meeting-combine-proposals.css';
import '../styles/meeting-analysis-surface-finish.css';
import { installBlueprintReveal } from '@shared/blueprint/blueprintController';
import { enableBackdropSurfaceFinish } from '@shared/theme/surfaceFinish';
import { installBasilTooltips } from '@shared/tooltip/basilTooltip';

enableBackdropSurfaceFinish();
installBlueprintReveal();
installBasilTooltips();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MeetingAnalysisApp />
  </React.StrictMode>,
);
