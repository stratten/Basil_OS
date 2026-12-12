import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import QuitJobsApp from '../components/quitJobs/QuitJobsApp';
import { installQuitJobsBridge } from '../components/quitJobs/quitJobsBridge';
import '../styles/theme.css';
import '../styles/components/quit-jobs.css';
import '../styles/quit-jobs-surface-finish.css';
import { enableBackdropSurfaceFinish } from '@shared/theme/surfaceFinish';

installQuitJobsBridge();
enableBackdropSurfaceFinish();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QuitJobsApp />
  </StrictMode>
);
