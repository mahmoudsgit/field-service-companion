import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { sf } from '../utils/api';
import CopyableWoNumber from './CopyableWoNumber';

// Read-only view of Field Engineer's van bin (ProductItem records at the configured
// bin location). Loads from the server's ~1h cache; Refresh forces a live pull.
export default function InventoryScreen() {
  const [items, setItems] = useState([]);
  const [binName, setBinName] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [loadedAt, setLoadedAt] = useState(null);
  const [search, setSearch] = useState('');
  const [showZero, setShowZero] = useState(false);

  const load = useCallback(async (fresh) => {
    fresh ? setRefreshing(true) : setLoading(true);
    setError(null);
    try {
      const data = await sf.productItems(fresh);
      setItems(data.items || []);
      setBinName(data.binLocationName || '');
      setLoadedAt(new Date());
    } catch (err) {
      setError(err.message);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(false); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((i) => (showZero ? true : (i.qty ?? 0) > 0))
      .filter((i) =>
        !q
          || (i.partNumber || '').toLowerCase().includes(q)
          || (i.name || '').toLowerCase().includes(q)
      )
      .sort((a, b) => (a.partNumber || '').localeCompare(b.partNumber || ''));
  }, [items, search, showZero]);

  const inStockCount = useMemo(() => items.filter((i) => (i.qty ?? 0) > 0).length, [items]);
  const totalUnits = useMemo(
    () => filtered.reduce((sum, i) => sum + (i.qty ?? 0), 0),
    [filtered]
  );

  return (
    <div className="flex flex-col gap-4 px-4 py-5 pb-32">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="section-heading">My Bin ({inStockCount} in stock)</h2>
          {binName && <p className="text-text-muted text-xs mt-0.5 truncate">{binName}</p>}
          {loadedAt && (
            <p className="text-text-muted text-[10px] font-display tracking-wider mt-0.5">
              as of {loadedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </p>
          )}
        </div>
        <button
          className="btn-secondary text-xs px-3 py-2 shrink-0"
          onClick={() => load(true)}
          disabled={refreshing || loading}
        >
          {refreshing ? (
            <span className="flex items-center gap-2">
              <span className="w-3.5 h-3.5 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
              Refreshing
            </span>
          ) : (
            'Refresh'
          )}
        </button>
      </div>

      {/* Search */}
      <input
        className="field-input"
        placeholder="Search by part number or name..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />

      {/* Zero-qty toggle */}
      <label className="flex items-center gap-2 text-xs text-text-secondary font-display tracking-wide select-none">
        <input
          type="checkbox"
          checked={showZero}
          onChange={(e) => setShowZero(e.target.checked)}
          className="accent-accent"
        />
        Show out-of-stock items
      </label>

      {/* Body */}
      {loading ? (
        <div className="flex items-center gap-2 text-text-muted text-sm py-12 justify-center">
          <span className="w-4 h-4 border-2 border-accent border-t-transparent rounded-full animate-spin" />
          Loading bin...
        </div>
      ) : error ? (
        <div className="text-center py-12">
          <p className="text-danger text-sm mb-3">{error}</p>
          <button className="btn-secondary text-sm" onClick={() => load(false)}>Try Again</button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 text-text-muted">
          <p className="font-display font-medium text-sm tracking-wide">
            {search.trim() ? 'No matching items' : 'No items in stock'}
          </p>
          {search.trim() && <p className="text-sm mt-1">Try a different search term.</p>}
        </div>
      ) : (
        <>
          <p className="text-[11px] font-display text-text-muted tracking-wider uppercase">
            {filtered.length} item{filtered.length !== 1 ? 's' : ''} · {totalUnits} unit{totalUnits !== 1 ? 's' : ''}
          </p>
          <div className="flex flex-col gap-2">
            {filtered.map((i) => {
              const qty = i.qty ?? 0;
              return (
                <div
                  key={i.id}
                  className={`card p-3 flex items-center justify-between gap-3 ${qty <= 0 ? 'opacity-50' : ''}`}
                >
                  <div className="min-w-0">
                    <CopyableWoNumber number={i.partNumber || '(no part #)'} className="text-sm" />
                    <p className="text-text-secondary text-xs truncate mt-0.5">{i.name}</p>
                  </div>
                  <span
                    className={`text-xs font-display font-bold px-2.5 py-1 rounded-full shrink-0 border ${
                      qty > 0
                        ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20'
                        : 'bg-surface-700 text-text-muted border-surface-600'
                    }`}
                  >
                    {qty}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
