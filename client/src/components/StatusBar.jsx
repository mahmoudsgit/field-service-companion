import React from 'react';
import { useApp } from '../context/AppContext';

export default function StatusBar() {
  const { sfStatus, claudeStatus, drafts } = useApp();

  const unsaved = Object.values(drafts).filter((d) => d.status === 'draft').length;

  function StatusDot({ status, label }) {
    const connected = status?.connected;
    const checking = status === null;
    return (
      <span
        className={`flex items-center gap-1.5 font-display text-[11px] font-semibold tracking-wider uppercase shrink-0 ${
          checking ? 'text-text-muted' : connected ? 'text-ok' : 'text-danger'
        }`}
        title={status?.error || (connected ? `${label} connected` : 'Not connected')}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            checking ? 'bg-text-muted' : connected ? 'bg-ok shadow-[0_0_6px_rgba(0,212,170,0.6)]' : 'bg-danger shadow-[0_0_6px_rgba(255,71,87,0.6)]'
          }`}
        />
        {label}
      </span>
    );
  }

  return (
    <div className="flex items-center gap-3 px-4 py-1.5 bg-surface-950/50 text-xs border-b border-surface-700/30">
      <StatusDot status={sfStatus} label="SF" />
      <span className="w-px h-3 bg-surface-700" />
      <StatusDot status={claudeStatus} label="AI" />

      {unsaved > 0 && (
        <>
          <span className="w-px h-3 bg-surface-700" />
          <span className="text-warn font-display text-[11px] font-semibold tracking-wider uppercase shrink-0">
            {unsaved} draft{unsaved !== 1 ? 's' : ''}
          </span>
        </>
      )}
    </div>
  );
}
