import React from 'react';

export default function ConfirmModal({ title, message, confirmLabel = 'Confirm', confirmClass = 'btn-danger', onConfirm, onCancel }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-surface-800 border border-surface-700 rounded-2xl w-full max-w-sm p-6 shadow-2xl animate-fade-up">
        <h3 className="text-lg font-display font-bold text-text-primary mb-2 tracking-wide">{title}</h3>
        {message && <p className="text-text-secondary mb-6 text-sm leading-relaxed">{message}</p>}
        <div className="flex flex-col gap-3">
          <button className={confirmClass} onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button className="btn-ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
