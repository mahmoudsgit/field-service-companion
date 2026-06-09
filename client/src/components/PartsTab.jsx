import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { claude, sf, fileToBase64 } from '../utils/api';
import { useSpeech } from '../hooks/useSpeech';
import ConfirmModal from './ConfirmModal';

/**
 * Product Consumed section per part card: link the part to Field Engineer's bin
 * stock (ProductItem), set the consumption fields, log to Salesforce.
 * Out-of-stock items are selectable but the backend skips them at create
 * time (never attempts, never errors — per Field Engineer).
 */
function ConsumeSection({ part, binItems, options, woSfId, onUpdate }) {
  const [search, setSearch] = useState('');
  const [logging, setLogging] = useState(false);
  const [logResult, setLogResult] = useState(null); // { kind: 'skipped'|'error', message }

  if (part.consumedId) {
    return (
      <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-3 flex items-center gap-2">
        <span className="text-emerald-400 text-sm">✓ Consumed in Salesforce</span>
        {part.productItemPartNumber && (
          <span className="text-text-muted text-xs">({part.productItemPartNumber} × {part.consumeQty || 1})</span>
        )}
      </div>
    );
  }

  if (!part.productItemId) {
    const q = search.trim().toLowerCase();
    const matches = q.length >= 2
      ? binItems.filter((i) =>
          i.partNumber.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)
        ).slice(0, 8)
      : [];
    return (
      <div className="flex flex-col gap-2">
        <label className="field-label">Link to Bin Stock (for Product Consumed)</label>
        <input
          className="field-input"
          placeholder="Search your bin by part number or name..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {matches.length > 0 && (
          <div className="flex flex-col gap-1">
            {matches.map((i) => (
              <button
                key={i.id}
                className={`text-left text-sm px-3 py-2 rounded-lg border transition-colors ${
                  i.qty > 0
                    ? 'bg-surface-800 border-surface-600 hover:border-accent/40'
                    : 'bg-surface-800/50 border-surface-700 text-text-muted'
                }`}
                onClick={() => {
                  onUpdate({
                    productItemId: i.id,
                    productItemName: i.name,
                    productItemPartNumber: i.partNumber,
                    productItemQty: i.qty,
                    consumeQty: part.consumeQty || 1,
                    partNumber: part.partNumber || i.partNumber,
                    name: part.name || i.name,
                  });
                  setSearch('');
                }}
              >
                <span className="font-display text-xs text-accent">{i.partNumber}</span>{' '}
                {i.name}
                <span className={`ml-2 text-xs ${i.qty > 0 ? 'text-text-muted' : 'text-warn'}`}>
                  {i.qty > 0 ? `qty ${i.qty}` : '⚠ out of stock'}
                </span>
              </button>
            ))}
          </div>
        )}
        {q.length >= 2 && matches.length === 0 && (
          <p className="text-text-muted text-xs">No match in your bin — part stays notes-only.</p>
        )}
      </div>
    );
  }

  const sel = (label, key, values) => (
    <div>
      <label className="field-label">{label}</label>
      <select
        className="field-input"
        value={part[key] || ''}
        onChange={(e) => onUpdate({ [key]: e.target.value })}
      >
        <option value="">— select —</option>
        {values.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    </div>
  );

  async function handleLogNow() {
    setLogging(true);
    setLogResult(null);
    try {
      const resp = await sf.createProductsConsumed(woSfId, [{
        partId: part.id,
        productItemId: part.productItemId,
        quantity: part.consumeQty || 1,
        consumptionType: part.consumptionType || '',
        decontaminated: part.decontaminated || '',
        rmaReturnReason: part.rmaReturnReason || '',
        serial: part.serialNumber || '',
        failureObserved: part.failureObserved || '',
      }]);
      if (resp.created.length > 0) {
        onUpdate({ consumedId: resp.created[0].id });
      } else if (resp.skipped.length > 0) {
        setLogResult({ kind: 'skipped', message: `Skipped — ${resp.skipped[0].reason}` });
      } else if (resp.errors.length > 0) {
        setLogResult({ kind: 'error', message: resp.errors[0].error });
      }
    } catch (err) {
      setLogResult({ kind: 'error', message: err.message });
    }
    setLogging(false);
  }

  return (
    <div className="flex flex-col gap-3 border-t border-surface-700/50 pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-secondary min-w-0 truncate">
          <span className="font-display text-accent">{part.productItemPartNumber}</span>{' '}
          {part.productItemName}
          <span className="text-text-muted"> · bin qty {part.productItemQty}</span>
        </p>
        <button
          className="text-danger text-xs px-1.5 py-0.5 rounded hover:bg-danger/10 shrink-0"
          onClick={() => onUpdate({
            productItemId: '', productItemName: '', productItemPartNumber: '', productItemQty: 0,
          })}
          aria-label="Unlink bin stock"
        >
          ✕ unlink
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="field-label">Qty Consumed</label>
          <input
            type="number"
            min="1"
            className="field-input"
            value={part.consumeQty || 1}
            onChange={(e) => onUpdate({ consumeQty: Math.max(1, parseInt(e.target.value, 10) || 1) })}
          />
        </div>
        {sel('Consumption Type', 'consumptionType', options.consumptionTypes)}
        {sel('Decontaminated', 'decontaminated', options.decontaminated)}
        {sel('RMA Return Reason', 'rmaReturnReason', options.rmaReturnReasons)}
      </div>

      <div>
        <label className="field-label">Failure Observed (optional)</label>
        <textarea
          className="field-input min-h-[60px]"
          placeholder="What failed / why is it being consumed?"
          value={part.failureObserved || ''}
          onChange={(e) => onUpdate({ failureObserved: e.target.value })}
        />
      </div>

      {logResult && (
        <p className={`text-xs ${logResult.kind === 'error' ? 'text-danger' : 'text-warn'}`}>
          {logResult.message}
        </p>
      )}

      <button
        className="btn-secondary text-sm"
        onClick={handleLogNow}
        disabled={logging || !woSfId}
      >
        {logging ? 'Logging...' : 'Log to Salesforce now'}
      </button>
      <p className="text-[10px] text-text-muted -mt-1">
        Also logs automatically with the normal job submit.
      </p>
    </div>
  );
}

/** Parse raw voice transcript into { name, serialNumber } */
function parsePart(text) {
  const match = text
    .trim()
    .match(/^(.+?)\s+(?:serial\s*(?:number)?|s\/?n)\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9\-\/]*)\s*$/i);
  if (match) {
    const name = match[1].trim();
    return {
      name: name.charAt(0).toUpperCase() + name.slice(1),
      serialNumber: match[2].trim().toUpperCase(),
    };
  }
  const clean = text.trim();
  return { name: clean.charAt(0).toUpperCase() + clean.slice(1), serialNumber: '' };
}

function PartVoiceModal({ onSave, onCancel }) {
  const { isListening, transcript, displayText, error, isSupported, start, stop, reset } =
    useSpeech();
  const [phase, setPhase] = useState('idle');
  const [name, setName] = useState('');
  const [partNumber, setPartNumber] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const wasListening = useRef(false);

  React.useEffect(() => {
    if (wasListening.current && !isListening && phase === 'recording') {
      if (transcript.trim()) {
        const parsed = parsePart(transcript);
        setName(parsed.name);
        setSerialNumber(parsed.serialNumber);
        setPhase('review');
      } else {
        setPhase('idle');
      }
    }
    wasListening.current = isListening;
  }, [isListening]);

  function handleStartStop() {
    if (isListening) {
      stop();
    } else {
      reset();
      setPhase('recording');
      start();
    }
  }

  function handleRetry() {
    reset();
    setName('');
    setSerialNumber('');
    setPhase('idle');
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface-950 text-text-primary">
      <div className="flex items-center justify-between px-5 pt-4 pb-4 border-b border-surface-700">
        <h2 className="text-lg font-display font-bold tracking-wide">ADD PART BY VOICE</h2>
        <button
          onClick={onCancel}
          className="text-text-muted hover:text-text-primary transition-colors p-1"
          aria-label="Close"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M5 5l10 10M15 5L5 15" />
          </svg>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6 flex flex-col gap-6">
        {phase === 'idle' && (
          <div className="text-center py-6">
            <p className="text-text-secondary mb-4">Tap the mic and say the part name.</p>
            <p className="text-text-muted text-sm">
              Include "serial number" to capture the S/N:
            </p>
            <p className="text-text-muted text-sm mt-1 font-display text-[13px]">
              "laser module" or "detector assembly serial number ABC-123"
            </p>
          </div>
        )}

        {phase === 'recording' && (
          <div className="flex-1">
            <p className="text-accent font-display font-semibold text-xs uppercase tracking-[0.15em] mb-3">
              {isListening ? 'Listening...' : 'Processing...'}
            </p>
            <div className="bg-surface-800 rounded-lg p-4 min-h-[80px] text-text-primary text-base leading-relaxed border border-surface-700">
              {displayText || (
                <span className="text-text-muted italic">Start speaking...</span>
              )}
            </div>
          </div>
        )}

        {phase === 'review' && (
          <div className="flex flex-col gap-4">
            <p className="text-text-secondary text-sm">Review and edit if needed:</p>
            <div>
              <label className="field-label">Part Name</label>
              <input
                className="field-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <label className="field-label">Part Number (optional)</label>
              <input
                className="field-input"
                value={partNumber}
                onChange={(e) => setPartNumber(e.target.value)}
                placeholder="e.g. N6-12345-00"
              />
            </div>
            <div>
              <label className="field-label">Serial Number (optional)</label>
              <input
                className="field-input"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
                placeholder="Leave blank if none"
              />
            </div>
          </div>
        )}

        {error && (
          <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 text-danger text-sm">
            {error}
          </div>
        )}
      </div>

      <div className="px-5 pb-6 pt-4 border-t border-surface-700 flex flex-col gap-3">
        {(phase === 'idle' || phase === 'recording') && (
          <div className="flex justify-center">
            <button
              onClick={handleStartStop}
              className={`relative w-20 h-20 rounded-full flex items-center justify-center transition-all active:scale-95 ${
                isListening
                  ? 'bg-danger animate-glow-pulse'
                  : 'bg-accent shadow-glow-strong hover:shadow-[0_0_40px_rgba(0,212,170,0.35)]'
              }`}
              aria-label={isListening ? 'Stop recording' : 'Start recording'}
            >
              {isListening && (
                <span className="absolute inset-0 rounded-full bg-danger animate-ping-slow opacity-40" />
              )}
              {isListening ? (
                <svg width="24" height="24" viewBox="0 0 24 24" fill="white"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
              ) : (
                <svg width="24" height="24" viewBox="0 0 16 16" fill="#0f1419">
                  <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
                  <path d="M3.5 6.5a.5.5 0 0 1 1 0v1a3.5 3.5 0 0 0 7 0v-1a.5.5 0 0 1 1 0v1a4.5 4.5 0 0 1-4 4.473V14h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-2.027A4.5 4.5 0 0 1 3.5 7.5v-1z" />
                </svg>
              )}
            </button>
          </div>
        )}

        {phase === 'review' && (
          <>
            <button
              className="btn-primary py-4"
              onClick={() => onSave({ name, partNumber, serialNumber })}
              disabled={!name.trim()}
            >
              Add Part
            </button>
            <button className="btn-ghost text-text-muted" onClick={handleRetry}>
              Re-record
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function PartsTab() {
  const { activeDraft, addPart, updatePart, deletePart } = useApp();
  const [showVoice, setShowVoice] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [extracting, setExtracting] = useState(null);
  const [extractError, setExtractError] = useState(null);
  const [binItems, setBinItems] = useState([]);
  const [pcOptions, setPcOptions] = useState(null);
  const fileInputRef = useRef(null);
  const activeCameraPartId = useRef(null);

  const parts = activeDraft?.parts || [];

  // Bin stock + consumption picklists — server caches both ~1h; failures just
  // leave the consume section unavailable (parts stay notes-only).
  useEffect(() => {
    let cancelled = false;
    sf.productItems()
      .then((d) => { if (!cancelled) setBinItems(d.items || []); })
      .catch(() => {});
    sf.productConsumedOptions()
      .then((d) => { if (!cancelled) setPcOptions(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Re-validate consumed badges against Salesforce: if a ProductConsumed
  // record was deleted in the SF browser, clear the part's consumedId so it
  // shows as unlogged and can be consumed again. Only a SUCCESSFUL fetch may
  // clear badges — a failed fetch must never make parts re-loggable (same
  // data-loss-guard philosophy as the timesheet sync).
  const sfRecordId = activeDraft?.sfRecordId;
  useEffect(() => {
    if (!sfRecordId) return;
    let cancelled = false;
    sf.getProductsConsumed(sfRecordId)
      .then((data) => {
        if (cancelled) return;
        const liveIds = new Set((data.records || []).map((r) => r.id));
        for (const p of activeDraft?.parts || []) {
          if (p.consumedId && !liveIds.has(p.consumedId)) {
            updatePart(p.id, { consumedId: '' });
          }
        }
      })
      .catch(() => {}); // unreachable SF: keep badges as-is
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sfRecordId]);

  function handleVoiceSave({ name, partNumber, serialNumber }) {
    addPart({ name, partNumber, serialNumber });
    setShowVoice(false);
  }

  function handleCameraClick(partId) {
    activeCameraPartId.current = partId;
    setExtractError(null);
    fileInputRef.current?.click();
  }

  async function handleFileChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const partId = activeCameraPartId.current;
    setExtracting(partId);
    setExtractError(null);

    try {
      const { base64, mediaType } = await fileToBase64(file);
      const result = await claude.extractSerial(base64, mediaType);

      if (result.success) {
        const extracted = result.extracted || {};
        const clean = (v) => (v && v !== 'Not clearly visible' && v !== 'None' ? v : '');
        const snKey = Object.keys(extracted).find((k) => /serial/i.test(k));
        const pnKey = Object.keys(extracted).find((k) => /part.*num|model/i.test(k));
        const sn = clean(snKey && extracted[snKey]);
        const pn = clean(pnKey && extracted[pnKey]);
        if (sn || pn) {
          const changes = {};
          if (sn) changes.serialNumber = sn;
          if (pn) changes.partNumber = pn;
          updatePart(partId, changes);
        } else {
          setExtractError({ partId, message: 'No serial or part number found in image - enter them manually.' });
        }
      } else {
        setExtractError({ partId, message: result.message });
      }
    } catch (err) {
      setExtractError({ partId, message: err.message });
    }

    setExtracting(null);
    activeCameraPartId.current = null;
  }

  return (
    <div className="flex flex-col gap-4 pb-32">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Add buttons */}
      <div className="flex gap-3">
        <button
          className="btn-primary flex-1 py-4"
          onClick={() => addPart({ name: '', serialNumber: '' })}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M7 1v12M1 7h12" />
          </svg>
          Add Part
        </button>
        <button className="btn-secondary flex-1" onClick={() => setShowVoice(true)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
            <path d="M3.5 6.5a.5.5 0 0 1 1 0v1a3.5 3.5 0 0 0 7 0v-1a.5.5 0 0 1 1 0v1a4.5 4.5 0 0 1-4 4.473V14h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-2.027A4.5 4.5 0 0 1 3.5 7.5v-1z" />
          </svg>
          Voice Add
        </button>
      </div>

      {/* Parts list */}
      {parts.length > 0 ? (
        <div className="flex flex-col gap-4">
          <h3 className="section-heading">
            Parts & Materials ({parts.length})
          </h3>
          {parts.map((part, idx) => (
            <div key={part.id} className="card p-4 flex flex-col gap-3 animate-fade-up">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-display font-bold text-text-muted uppercase tracking-[0.2em]">Item {idx + 1}</span>
                <button
                  className="text-danger text-xs font-display font-medium px-2 py-1 uppercase tracking-wider hover:bg-danger/10 rounded transition-colors"
                  onClick={() => setDeleteTarget(part.id)}
                >
                  Remove
                </button>
              </div>

              <div>
                <label className="field-label">Part Name</label>
                <input
                  className="field-input"
                  placeholder="e.g. Laser Module, Detector Assembly..."
                  value={part.name ?? part.description ?? ''}
                  onChange={(e) => updatePart(part.id, { name: e.target.value })}
                />
              </div>

              <div>
                <label className="field-label">Part Number (optional)</label>
                <input
                  className="field-input"
                  placeholder="e.g. N6-12345-00"
                  value={part.partNumber ?? ''}
                  onChange={(e) => updatePart(part.id, { partNumber: e.target.value })}
                />
              </div>

              <div>
                <label className="field-label">Serial Number (optional)</label>
                <input
                  className="field-input"
                  placeholder="Leave blank if not applicable"
                  value={part.serialNumber ?? ''}
                  onChange={(e) => updatePart(part.id, { serialNumber: e.target.value })}
                />
              </div>

              {extractError?.partId === part.id && (
                <div className="bg-warn/10 border border-warn/20 rounded-lg p-3">
                  <p className="text-warn text-sm font-semibold">Could not read label</p>
                  <p className="text-warn/80 text-xs mt-1">{extractError.message}</p>
                </div>
              )}

              <button
                className="btn-secondary text-sm"
                onClick={() => handleCameraClick(part.id)}
                disabled={extracting === part.id}
              >
                {extracting === part.id ? (
                  <span className="flex items-center gap-2 justify-center">
                    <span className="w-4 h-4 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                    Reading label...
                  </span>
                ) : (
                  <>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                      <rect x="1" y="3" width="14" height="10" rx="2" />
                      <circle cx="8" cy="8" r="2.5" />
                    </svg>
                    Scan Label for P/N + S/N
                  </>
                )}
              </button>

              {binItems.length > 0 && pcOptions && (
                <ConsumeSection
                  part={part}
                  binItems={binItems}
                  options={pcOptions}
                  woSfId={activeDraft?.sfRecordId}
                  onUpdate={(changes) => updatePart(part.id, changes)}
                />
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-center py-12 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <path d="M8 2L2 5v6l6 3 6-3V5L8 2z" />
              <path d="M2 5l6 3M8 8v6M14 5l-6 3" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No parts logged yet</p>
          <p className="text-sm mt-1 text-text-muted">
            Add parts by voice, type, or scan a label.
          </p>
        </div>
      )}

      {showVoice && (
        <PartVoiceModal onSave={handleVoiceSave} onCancel={() => setShowVoice(false)} />
      )}

      {deleteTarget && (
        <ConfirmModal
          title="Remove Part?"
          message="This part entry will be permanently removed."
          confirmLabel="Remove"
          confirmClass="btn-danger"
          onConfirm={() => {
            deletePart(deleteTarget);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
