import React, { useState } from 'react';

const COPY_ICON = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted shrink-0">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5V3.5a1.5 1.5 0 00-1.5-1.5H3.5A1.5 1.5 0 002 3.5V9a1.5 1.5 0 001.5 1.5h2" />
  </svg>
);

/**
 * Tappable work order number that copies to clipboard.
 * @param {string} number — the WO number to display and copy
 * @param {string} [className] — extra classes for the text (font size, etc.)
 */
export default function CopyableWoNumber({ number, className = '' }) {
  const [copied, setCopied] = useState(false);

  function handleCopy(e) {
    e.stopPropagation();
    navigator.clipboard.writeText(number).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <span
      role="button"
      tabIndex={0}
      onClick={handleCopy}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleCopy(e); } }}
      className={`font-display font-bold text-text-primary leading-tight tracking-wider inline-flex items-center gap-1.5 hover:text-accent transition-colors select-text cursor-pointer ${className}`}
      title="Tap to copy"
    >
      {number}
      {copied ? (
        <span className="text-ok text-[10px] font-semibold uppercase tracking-wider shrink-0">Copied!</span>
      ) : (
        COPY_ICON
      )}
    </span>
  );
}
