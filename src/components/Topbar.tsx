import React from 'react';
import { Archive, Database, Menu, Upload } from 'lucide-react';
import type { ActiveTab } from './Sidebar';

interface TopbarProps {
  activeTab: ActiveTab;
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  isNeonConnected?: boolean;
  lastSyncedAt?: string | null;
  onOpenSnapshotModal?: () => void;
  onOpenNeonModal?: () => void;
  onOpenTargetUpload?: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  activeTab,
  isSidebarCollapsed,
  onToggleSidebar,
  isNeonConnected = false,
  lastSyncedAt,
  onOpenSnapshotModal,
  onOpenNeonModal,
  onOpenTargetUpload,
}) => {
  const pageTitles: Record<ActiveTab, string> = {
    dashboard: 'Dashboard',
    working: 'Data Analyst',
    final: 'Final Data',
    wilayah: 'Data Wilayah',
    pten: 'Data PTEN',
    master: 'Data Cabang',
    mapping_role: 'Data Mapping Role',
    kodepos: 'Data Kode Pos',
    tracking_merchant: 'Tracking Merchant',
  };

  return (
    <header className="app-topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="topbar-hamburger-btn"
          onClick={onToggleSidebar}
          id="btn-toggle-sidebar"
          title={isSidebarCollapsed ? 'Tampilkan Menu Sidebar' : 'Sembunyikan / Perkecil Sidebar'}
          aria-label="Toggle Sidebar"
        >
          <Menu size={19} />
        </button>
        <span className="topbar-title" aria-current="page">{pageTitles[activeTab]}</span>
      </div>

      <div className="topbar-right">
        <span
          className={`topbar-cloud-status ${isNeonConnected ? 'is-connected' : 'is-offline'}`}
          role="status"
          aria-label={isNeonConnected ? 'Database cloud terhubung' : 'Database cloud tidak terhubung; mode lokal'}
          title={isNeonConnected ? 'Database cloud terhubung' : 'Database cloud tidak terhubung; aplikasi dapat berjalan dengan data lokal'}
        >
          <span className="topbar-cloud-dot" aria-hidden="true" />
          <span className="topbar-cloud-label">{isNeonConnected ? 'Cloud aktif' : 'Mode lokal'}</span>
        </span>
        {lastSyncedAt && (
          <span className="topbar-sync-time" title={`Aktivitas cloud terakhir: ${lastSyncedAt}`}>
            Sinkron {lastSyncedAt}
          </span>
        )}
        {onOpenTargetUpload && (
          <button type="button" className="btn btn-outline btn-sm topbar-action" onClick={onOpenTargetUpload} aria-label="Unggah data Target" title="Unggah data Target">
            <Upload size={14} />
            <span className="topbar-action-label">Unggah Target</span>
          </button>
        )}
        {onOpenNeonModal && (
          <button type="button" className="btn btn-outline btn-sm topbar-action" onClick={onOpenNeonModal} aria-label="Status database cloud" title="Status database cloud">
            <Database size={14} />
            <span className="topbar-action-label">Database</span>
          </button>
        )}
        {onOpenSnapshotModal && (
          <button type="button" className="btn btn-outline btn-sm topbar-action" onClick={onOpenSnapshotModal} aria-label="Cadangkan atau pulihkan snapshot" title="Cadangkan atau pulihkan snapshot">
            <Archive size={14} />
            <span className="topbar-action-label">Snapshot</span>
          </button>
        )}
      </div>
    </header>
  );
};
