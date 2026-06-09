import React, { useState, useEffect, useCallback, useRef } from 'react';
import CopyableWoNumber from './CopyableWoNumber';
import { fileToBase64 } from '../utils/api';

function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

const STATUS_COLORS = {
  'Pending': 'bg-warn/15 text-warn border-warn/20',
  'Submitted': 'bg-accent/15 text-accent border-accent/20',
  'Received': 'bg-ok/15 text-ok border-ok/20',
  'Draft': 'bg-surface-700 text-text-secondary border-surface-600',
  'Shipped': 'bg-purple-500/15 text-purple-400 border-purple-500/20',
  'Canceled': 'bg-danger/15 text-danger border-danger/20',
  'Closed': 'bg-surface-700 text-text-muted border-surface-600',
};

function getStatusColor(status) {
  return STATUS_COLORS[status] || 'bg-surface-700 text-text-secondary border-surface-600';
}

// --------------- Form Downloads ---------------

function FormDownloads({ roId }) {
  const [downloading, setDownloading] = useState(null);

  async function handleDownload(type, label) {
    setDownloading(type);
    try {
      const res = await fetch(`/api/forms/${roId}/${type}`, { credentials: 'same-origin' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Download failed' }));
        alert(err.error || 'Download failed');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.headers.get('content-disposition')?.match(/filename="(.+)"/)?.[1] || `${label}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert('Download failed: ' + err.message);
    } finally {
      setDownloading(null);
    }
  }

  return (
    <div className="card p-4">
      <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Forms</h3>
      <div className="flex flex-col gap-2">
        <button
          className="btn-primary w-full py-3 flex items-center justify-center gap-2"
          onClick={() => handleDownload('both', 'RMA_Forms')}
          disabled={!!downloading}
        >
          {downloading === 'both' ? (
            <span className="flex items-center gap-2">
              <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
              Generating...
            </span>
          ) : (
            <>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 2v9M4 8l4 4 4-4M2 13h12"/></svg>
              Download Both Forms (PDF)
            </>
          )}
        </button>
        <div className="flex gap-2">
          <button
            className="btn-ghost flex-1 py-2 text-xs"
            onClick={() => handleDownload('decon', 'Decon_Form')}
            disabled={!!downloading}
          >
            {downloading === 'decon' ? 'Generating...' : 'Decon Form'}
          </button>
          <button
            className="btn-ghost flex-1 py-2 text-xs"
            onClick={() => handleDownload('rma', 'RMA_Form')}
            disabled={!!downloading}
          >
            {downloading === 'rma' ? 'Generating...' : 'RMA Form'}
          </button>
        </div>
      </div>
    </div>
  );
}

// --------------- Detail View ---------------

function DetailView({ returnOrder: ro, onBack }) {
  const [trackingNumber, setTrackingNumber] = useState(ro.trackingNumber || '');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState(null);
  const [photos, setPhotos] = useState([]);
  const [loadingPhotos, setLoadingPhotos] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [viewingPhoto, setViewingPhoto] = useState(null);
  const fileInputRef = useRef(null);

  const roId = ro.id;
  console.log('[RMAScreen Detail] RO object:', JSON.stringify({ rmaNumber: ro.rmaNumber, workOrderNumber: ro.workOrderNumber, returnType: ro.returnType, trackingNumber: ro.trackingNumber }));

  // Fetch photos
  const fetchPhotos = useCallback(async () => {
    setLoadingPhotos(true);
    try {
      const res = await fetch(`/api/return-orders/${roId}/photos`);
      const data = await res.json();
      if (res.ok) {
        setPhotos(data.photos || []);
      }
    } catch {
      // ignore
    }
    setLoadingPhotos(false);
  }, [roId]);

  useEffect(() => {
    fetchPhotos();
  }, [fetchPhotos]);

  async function handleSave() {
    setSaving(true);
    setSaveMsg(null);
    try {
      const res = await fetch(`/api/return-orders/${roId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: { Return_Package_Tracking__c: trackingNumber } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      setSaveMsg({ type: 'ok', text: 'Tracking number saved.' });
    } catch (err) {
      setSaveMsg({ type: 'error', text: err.message });
    }
    setSaving(false);
  }

  async function handlePhotoCapture(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadProgress('Processing image...');
    try {
      const { base64, mediaType } = await fileToBase64(file);
      setUploadProgress('Uploading...');
      const res = await fetch(`/api/return-orders/${roId}/photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64, mediaType, fileName: file.name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      setUploadProgress('Done!');
      fetchPhotos();
    } catch (err) {
      setUploadProgress(`Error: ${err.message}`);
    }
    setTimeout(() => {
      setUploading(false);
      setUploadProgress('');
    }, 2000);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  return (
    <div className="flex flex-col gap-5 px-4 py-5 pb-10 stagger-children">
      {/* Back button */}
      <div>
        <button
          className="text-accent text-xs font-display font-semibold mb-4 flex items-center gap-1.5 uppercase tracking-wider hover:text-accent-300 transition-colors"
          onClick={onBack}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M9 3L4 7l5 4" />
          </svg>
          Back to RMAs
        </button>

        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <CopyableWoNumber number={ro.returnOrderNumber} className="text-2xl" />
            {ro.accountName && <p className="text-text-secondary text-sm mt-0.5">{ro.accountName}</p>}
          </div>
          <span
            className={`text-[10px] font-display font-bold px-2.5 py-1 rounded-full shrink-0 uppercase tracking-wider border ${getStatusColor(ro.status)}`}
          >
            {ro.status || 'Unknown'}
          </span>
        </div>
      </div>

      {/* Fields card */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Details</h3>
        <div className="flex flex-col gap-2">
          {ro.workOrderNumber && (
            <div className="flex gap-3">
              <span className="text-text-muted text-sm font-display font-medium w-28 shrink-0 uppercase text-[11px] tracking-wider pt-0.5">Work Order</span>
              <CopyableWoNumber number={ro.workOrderNumber} className="text-sm" />
            </div>
          )}
          {ro.rmaNumber && (
            <div className="flex gap-3">
              <span className="text-text-muted text-sm font-display font-medium w-28 shrink-0 uppercase text-[11px] tracking-wider pt-0.5">RMA #</span>
              <span className="text-text-primary text-sm">{ro.rmaNumber}</span>
            </div>
          )}
          {ro.returnType && (
            <div className="flex gap-3">
              <span className="text-text-muted text-sm font-display font-medium w-28 shrink-0 uppercase text-[11px] tracking-wider pt-0.5">Return Type</span>
              <span className="text-text-primary text-sm">{ro.returnType}</span>
            </div>
          )}
          {ro.createdDate && (
            <div className="flex gap-3">
              <span className="text-text-muted text-sm font-display font-medium w-28 shrink-0 uppercase text-[11px] tracking-wider pt-0.5">Created</span>
              <span className="text-text-primary text-sm">{fmtDate(ro.createdDate)}</span>
            </div>
          )}
          {ro.trackingNumber && (
            <div className="flex gap-3">
              <span className="text-text-muted text-sm font-display font-medium w-28 shrink-0 uppercase text-[11px] tracking-wider pt-0.5">Tracking #</span>
              <span className="text-text-primary text-sm">{ro.trackingNumber}</span>
            </div>
          )}
          {ro.description && (
            <div className="flex flex-col gap-1 mt-1">
              <span className="text-text-muted text-sm font-display font-medium uppercase text-[11px] tracking-wider">Description</span>
              <p className="text-text-primary text-sm leading-relaxed whitespace-pre-wrap">{ro.description}</p>
            </div>
          )}
        </div>
      </div>

      {/* Form Downloads */}
      <FormDownloads roId={roId} />

      {/* Tracking Number editable */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Tracking Number</h3>
        <input
          type="text"
          value={trackingNumber}
          onChange={(e) => setTrackingNumber(e.target.value)}
          placeholder="Enter tracking number..."
          className="field-input mb-3"
        />
        <button
          className="btn-primary w-full py-3"
          onClick={handleSave}
          disabled={saving}
        >
          {saving ? (
            <span className="flex items-center justify-center gap-2">
              <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
              Saving...
            </span>
          ) : (
            'Save Changes'
          )}
        </button>
        {saveMsg && (
          <div className={`mt-2 text-sm font-display ${saveMsg.type === 'ok' ? 'text-ok' : 'text-danger'}`}>
            {saveMsg.text}
          </div>
        )}
      </div>

      {/* Photo upload */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Photos</h3>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePhotoCapture}
          className="hidden"
        />
        <button
          className="btn-ghost w-full py-3 flex items-center justify-center gap-2 mb-3"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
        >
          {uploading ? (
            <span className="flex items-center gap-2">
              <span className="w-4 h-4 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
              {uploadProgress}
            </span>
          ) : (
            <>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-accent">
                <rect x="2" y="3" width="12" height="10" rx="2" />
                <circle cx="8" cy="8" r="2.5" />
                <circle cx="11.5" cy="5" r="0.75" fill="currentColor" />
              </svg>
              Take Photo
            </>
          )}
        </button>

        {/* Photo grid */}
        {loadingPhotos ? (
          <div className="text-center py-6">
            <div className="inline-block w-5 h-5 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
          </div>
        ) : photos.length > 0 ? (
          <div className="grid grid-cols-3 gap-2">
            {photos.map((photo, i) => {
              const imgSrc = `/api/return-orders/${roId}/photos/${photo.id}/data`;
              return (
                <button
                  key={photo.id || i}
                  className="aspect-square rounded-lg overflow-hidden border border-surface-700 hover:border-accent/30 transition-colors bg-surface-800"
                  onClick={() => setViewingPhoto({ ...photo, imgSrc })}
                >
                  <img
                    src={imgSrc}
                    alt={photo.title || `Photo ${i + 1}`}
                    className="w-full h-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-text-muted italic text-sm text-center py-4">No photos attached</p>
        )}
      </div>

      {/* Full-size photo viewer */}
      {viewingPhoto && (
        <div
          className="fixed inset-0 bg-black/90 z-50 flex flex-col items-center justify-center p-4"
          onClick={() => setViewingPhoto(null)}
        >
          <button
            className="absolute top-4 right-4 text-white/80 hover:text-white transition-colors p-2"
            onClick={() => setViewingPhoto(null)}
          >
            <svg width="24" height="24" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
          <img
            src={viewingPhoto.imgSrc}
            alt={viewingPhoto.title || 'Photo'}
            className="max-w-full max-h-[80vh] rounded-lg object-contain"
            onClick={(e) => e.stopPropagation()}
          />
          {viewingPhoto.title && (
            <p className="text-white/70 text-sm mt-3 font-display">{viewingPhoto.title}</p>
          )}
        </div>
      )}
    </div>
  );
}

// --------------- List View ---------------

export default function RMAScreen() {
  const [returnOrders, setReturnOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState('All');
  const [selectedRO, setSelectedRO] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [bulkDownloading, setBulkDownloading] = useState(null); // null | 'both' | 'decon' | 'rma'

  function toggleSelect(id) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function handleBulkDownload(formType) {
    if (selected.size === 0) return;
    setBulkDownloading(formType);
    try {
      const res = await fetch('/api/forms/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ roIds: [...selected], forms: formType }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Download failed' }));
        alert(err.error || 'Download failed');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const prefix = formType === 'decon' ? 'Decon_Forms_Bulk'
        : formType === 'rma' ? 'RMA_Forms_Bulk'
        : 'RMA_Decon_Forms_Bulk';
      a.download = `${prefix}_${selected.size}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setSelectMode(false);
      setSelected(new Set());
    } catch (err) {
      alert('Download failed: ' + err.message);
    } finally {
      setBulkDownloading(null);
    }
  }

  const fetchReturnOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/return-orders/list');
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error(`Expected JSON but got ${contentType} (HTTP ${res.status}). The /api/return-orders route may not be registered on the server.`);
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const ros = data.returnOrders || [];
      if (ros.length > 0) {
        console.log('[RMAScreen] First RMA object from API:', JSON.stringify(ros[0], null, 2));
        console.log('[RMAScreen] rmaNumber:', ros[0].rmaNumber, '| workOrderNumber:', ros[0].workOrderNumber, '| returnType:', ros[0].returnType, '| trackingNumber:', ros[0].trackingNumber);
      }
      setReturnOrders(ros);
    } catch (err) {
      setError(err.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchReturnOrders();
  }, [fetchReturnOrders]);

  // Collect unique statuses for filter buttons
  const baseStatuses = ['All', 'Pending', 'Submitted', 'Received'];
  const dynamicStatuses = returnOrders
    .map((ro) => ro.status)
    .filter(Boolean)
    .filter((s) => !baseStatuses.includes(s));
  const filterOptions = [...baseStatuses, ...new Set(dynamicStatuses)];

  // Filter by status
  const statusFiltered = activeFilter === 'All'
    ? returnOrders
    : returnOrders.filter((ro) => ro.status === activeFilter);

  // Filter by search
  const filtered = statusFiltered.filter((ro) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return [
      ro.returnOrderNumber,
      ro.accountName,
      ro.workOrderNumber,
      ro.description,
      ro.status,
      ro.rmaNumber,
      ro.trackingNumber,
      ro.returnType,
    ].some((field) => field && String(field).toLowerCase().includes(q));
  });

  // Detail view
  if (selectedRO) {
    return (
      <DetailView
        returnOrder={selectedRO}
        onBack={() => setSelectedRO(null)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5 px-4 py-5">
      {/* Header with refresh */}
      <div className="flex items-center justify-between">
        <h2 className="section-heading">
          Return Orders ({returnOrders.length})
        </h2>
        <div className="flex items-center gap-2">
        {!selectMode ? (
          <button
            className="text-text-muted text-xs font-display font-semibold uppercase tracking-wider hover:text-accent transition-colors px-2 py-1"
            onClick={() => { setSelectMode(true); setSelected(new Set()); }}
          >
            Select
          </button>
        ) : (
          <button
            className="text-text-muted text-xs font-display font-semibold uppercase tracking-wider hover:text-accent transition-colors px-2 py-1"
            onClick={() => { setSelectMode(false); setSelected(new Set()); }}
          >
            Cancel
          </button>
        )}
        <button
          className="text-accent text-xs font-display font-semibold uppercase tracking-wider hover:text-accent-300 transition-colors flex items-center gap-1.5 px-2 py-1"
          onClick={fetchReturnOrders}
          disabled={loading}
        >
          {loading ? (
            <span className="w-3.5 h-3.5 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M1 8a7 7 0 0 1 13.2-3.2" />
              <path d="M15 8a7 7 0 0 1-13.2 3.2" />
              <path d="M14.2 1v3.8H10.4" />
              <path d="M1.8 15v-3.8h3.8" />
            </svg>
          )}
          Refresh
        </button>
        </div>
      </div>

      {/* Bulk download bar */}
      {selectMode && (
        <div className="flex items-center justify-between gap-2 bg-surface-800 border border-surface-700 rounded-lg px-4 py-2">
          <span className="text-text-secondary text-xs font-display whitespace-nowrap">{selected.size} selected</span>
          <div className="flex items-center gap-1.5">
            {[
              { type: 'both', label: 'Both', cls: 'btn-primary' },
              { type: 'decon', label: 'Decon', cls: 'btn-secondary' },
              { type: 'rma', label: 'RMA', cls: 'btn-secondary' },
            ].map(({ type, label, cls }) => (
              <button
                key={type}
                className={`${cls} text-xs py-1.5 px-3`}
                onClick={() => handleBulkDownload(type)}
                disabled={selected.size === 0 || bulkDownloading !== null}
              >
                {bulkDownloading === type ? 'Generating…' : label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Filter pills */}
      <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 scrollbar-none">
        {filterOptions.map((filter) => (
          <button
            key={filter}
            className={`shrink-0 text-xs font-display font-semibold px-3.5 py-1.5 rounded-full border uppercase tracking-wider transition-colors ${
              activeFilter === filter
                ? 'bg-accent/15 text-accent border-accent/30'
                : 'bg-surface-800 text-text-muted border-surface-700 hover:border-surface-600'
            }`}
            onClick={() => setActiveFilter(filter)}
          >
            {filter}
          </button>
        ))}
      </div>

      {/* Search */}
      {returnOrders.length > 0 && (
        <div className="sticky top-0 z-10 bg-bg/95 backdrop-blur-sm pb-1 -mt-3">
          <div className="relative">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none">
              <circle cx="7" cy="7" r="5" />
              <path d="M11 11l3.5 3.5" />
            </svg>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search return orders..."
              className="w-full bg-surface-800 border border-surface-700 rounded-lg pl-9 pr-9 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent/40 transition-colors"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-secondary transition-colors p-0.5"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-danger/10 border border-danger/20 rounded-lg p-3">
          <p className="text-danger text-sm font-semibold">Error loading return orders</p>
          <p className="text-danger/80 text-sm mt-1">{error}</p>
        </div>
      )}

      {/* Content */}
      {loading && returnOrders.length === 0 ? (
        <div className="text-center py-16">
          <div className="inline-block w-8 h-8 border-[2.5px] border-accent border-t-transparent rounded-full animate-spin mb-4" />
          <p className="text-text-secondary font-display text-sm tracking-wide">Loading return orders...</p>
        </div>
      ) : !loading && returnOrders.length === 0 && !error ? (
        <div className="text-center py-16 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <path d="M4 2h8l2 4v8a1 1 0 01-1 1H3a1 1 0 01-1-1V6l2-4z" />
              <path d="M2 6h12" />
              <path d="M6 9h4" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No return orders found</p>
          <p className="text-sm mt-1">Return orders from Salesforce will appear here.</p>
        </div>
      ) : filtered.length === 0 && (search.trim() || activeFilter !== 'All') ? (
        <div className="text-center py-16 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <circle cx="7" cy="7" r="5" />
              <path d="M11 11l3.5 3.5" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No return orders found</p>
          <p className="text-sm mt-1">Try a different search term or filter.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 stagger-children">
          {filtered.map((ro) => (
              <button
                key={ro.id}
                className={`card p-4 text-left w-full hover:border-accent/20 transition-colors ${selectMode && selected.has(ro.id) ? 'border-accent/40 bg-accent/5' : ''}`}
                onClick={() => selectMode ? toggleSelect(ro.id) : setSelectedRO(ro)}
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-start gap-3 min-w-0">
                    {selectMode && (
                      <div className={`w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 mt-0.5 ${selected.has(ro.id) ? 'bg-accent border-accent' : 'border-surface-600'}`}>
                        {selected.has(ro.id) && <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round"><path d="M2.5 6l2.5 2.5 4.5-5"/></svg>}
                      </div>
                    )}
                    <CopyableWoNumber number={ro.returnOrderNumber} className="text-lg" />
                    {ro.accountName && (
                      <p className="text-text-secondary text-sm truncate mt-0.5">{ro.accountName}</p>
                    )}
                  </div>
                  <span
                    className={`text-[10px] font-display font-bold px-2.5 py-1 rounded-full shrink-0 uppercase tracking-wider border ${getStatusColor(ro.status)}`}
                  >
                    {ro.status || 'Unknown'}
                  </span>
                </div>

                {ro.description && (
                  <p className="text-text-muted text-xs mt-1 mb-2 line-clamp-2 leading-relaxed">{ro.description}</p>
                )}

                {(ro.workOrderNumber || ro.rmaNumber || ro.returnType) && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-display text-text-muted tracking-wider mb-1.5">
                    {ro.workOrderNumber && (
                      <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        <span className="uppercase">WO:</span>
                        <CopyableWoNumber number={ro.workOrderNumber} className="text-[11px]" />
                      </span>
                    )}
                    {ro.rmaNumber && (
                      <span className="flex items-center gap-1">
                        <span className="uppercase">RMA:</span>
                        <span className="text-text-secondary">{ro.rmaNumber}</span>
                      </span>
                    )}
                    {ro.returnType && (
                      <span className="flex items-center gap-1">
                        <span className="uppercase">Type:</span>
                        <span className="text-text-secondary">{ro.returnType}</span>
                      </span>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-display text-text-muted tracking-wider">
                  {ro.trackingNumber && (
                    <span className="flex items-center gap-1">
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="shrink-0">
                        <rect x="1" y="3" width="10" height="6" rx="1" />
                        <path d="M3 6h6" />
                      </svg>
                      <span className="text-text-secondary">{ro.trackingNumber}</span>
                    </span>
                  )}
                  <span className="ml-auto shrink-0">{fmtDate(ro.createdDate)}</span>
                </div>
              </button>
          ))}
        </div>
      )}
    </div>
  );
}
