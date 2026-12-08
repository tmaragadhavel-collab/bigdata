/**
 * App.tsx
 *
 * Router and shell. Components reach data only through hooks, so this file knows
 * nothing about providers, JSON or analytics.
 */

import { useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import { Sidebar } from '@/components/Layout/Sidebar';
import { TopBar } from '@/components/Layout/TopBar';
import { PipelineStrip } from '@/components/Layout/PipelineStrip';
import { ErrorState, Panel } from '@/components/common';
import { FilterProvider } from '@/hooks/useFilters';
import { useDatasetMetadata, useRefreshData } from '@/hooks/queries';
import { useTheme } from '@/hooks/useTheme';
import DashboardPage from '@/pages/Dashboard';
import TransformersPage from '@/pages/Transformers';
import DatasetUploadPage from '@/pages/DatasetUpload';
import MlTrainingPage from '@/pages/MlTraining';
import { NotFoundPage } from '@/pages/Placeholder';
import TransformerDetailPage from '@/pages/TransformerDetail';
import RiskAnalysisPage from '@/pages/RiskAnalysis';
import FactorAnalysisPage from '@/pages/FactorAnalysis';
import LocationAnalysisPage from '@/pages/LocationAnalysis';
import AlertsPage from '@/pages/Alerts';
import DatasetExplorerPage from '@/pages/DatasetExplorer';
import BigDataPipelinePage from '@/pages/BigDataPipeline';
import SystemInfoPage from '@/pages/SystemInfo';

function Shell(): JSX.Element {
  const { theme, toggleTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const meta = useDatasetMetadata();
  const refresh = useRefreshData();

  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar
        collapsed={collapsed}
        onToggle={() => setCollapsed((v) => !v)}
        loadedCount={meta.data?.loadedRowCount}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          meta={meta.data}
          theme={theme}
          onToggleTheme={toggleTheme}
          onRefresh={refresh}
        />
        <PipelineStrip loadedCount={meta.data?.loadedRowCount} />

        <main className="blueprint-grid flex-1 overflow-y-auto px-5 py-4">

          {meta.error !== null ? (
            <Panel label="Snapshot not available">
              <ErrorState error={meta.error} />
            </Panel>
          ) : (
            <Routes>
              <Route path="/" element={<DashboardPage mode={theme} />} />
              <Route path="/transformers" element={<TransformersPage />} />
              <Route path="/upload" element={<DatasetUploadPage />} />
              <Route path="/ml" element={<MlTrainingPage />} />
              <Route path="/transformers/:id" element={<TransformerDetailPage mode={theme} />} />
              <Route path="/risk" element={<RiskAnalysisPage mode={theme} />} />
              <Route path="/factors" element={<FactorAnalysisPage mode={theme} />} />
              <Route path="/locations" element={<LocationAnalysisPage mode={theme} />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/dataset" element={<DatasetExplorerPage />} />
              <Route path="/pipeline" element={<BigDataPipelinePage />} />
              <Route path="/system" element={<SystemInfoPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          )}
        </main>
      </div>
    </div>
  );
}

export default function App(): JSX.Element {
  return (
    <BrowserRouter>
      <FilterProvider>
        <Shell />
      </FilterProvider>
    </BrowserRouter>
  );
}
