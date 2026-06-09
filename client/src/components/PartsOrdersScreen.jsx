import React, { useState, useEffect, useCallback } from 'react';
import { partsOrders } from '../utils/api';

function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

function fmtDateTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

// Color coding based on Salesforce shipment status
function getTrackingStatus(shipment) {
  if (!shipment || !shipment.trackingNumber) {
    return { label: 'No Tracking', color: 'text-text-muted', bg: 'bg-surface-700', border: 'border-surface-600', dot: 'bg-surface-500' };
  }
  if (shipment.status === 'Delivered' || shipment.actualDeliveryDate) {
    return { label: 'Delivered', color: 'text-ok', bg: 'bg-ok/10', border: 'border-ok/20', dot: 'bg-ok' };
  }
  if (shipment.status === 'Shipped') {
    return { label: 'In Transit', color: 'text-warn', bg: 'bg-warn/10', border: 'border-warn/20', dot: 'bg-warn' };
  }
  // Has tracking number — show "Track on FedEx" prompt
  return { label: 'Has Tracking', color: 'text-accent', bg: 'bg-accent/10', border: 'border-accent/20', dot: 'bg-accent' };
}

function getPrStatusStyle(status) {
  switch (status) {
    case 'Received': return 'bg-ok/15 text-ok border-ok/20';
    case 'Submitted': return 'bg-accent/15 text-accent border-accent/20';
    case 'Pending Approval': return 'bg-warn/15 text-warn border-warn/20';
    case 'Draft': return 'bg-surface-700 text-text-secondary border-surface-600';
    default: return 'bg-surface-700 text-text-secondary border-surface-600';
  }
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).catch(() => {});
}

function TrackingBadge({ shipment }) {
  const status = getTrackingStatus(shipment);
  const [copied, setCopied] = useState(false);

  const trackingNumber = shipment?.trackingNumber;
  const fedexUrl = trackingNumber
    ? `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(trackingNumber)}`
    : null;

  function handleCopy(e) {
    e.stopPropagation();
    if (!trackingNumber) return;
    copyToClipboard(trackingNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (!trackingNumber) {
    return (
      <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full border ${status.bg} ${status.color} ${status.border}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${status.dot}`} />
        {status.label}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full border ${status.bg} ${status.color} ${status.border}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${status.dot}`} />
        {status.label}
        {shipment.actualDeliveryDate && (
          <span className="opacity-70 ml-1">{fmtDateTime(shipment.actualDeliveryDate)}</span>
        )}
      </span>
      <div className="flex items-center gap-1.5">
        <a
          href={fedexUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-mono text-accent hover:underline truncate flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          {trackingNumber}
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0">
            <path d="M5 3h8v8" />
            <path d="M13 3L3 13" />
          </svg>
        </a>
        <button
          onClick={handleCopy}
          className="shrink-0 text-text-muted hover:text-accent transition-colors p-0.5"
          title="Copy tracking number"
        >
          {copied ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-ok">
              <path d="M3 8.5l3 3 7-7" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <rect x="5" y="5" width="8" height="8" rx="1.5" />
              <path d="M3 11V3.5A1.5 1.5 0 014.5 2H11" />
            </svg>
          )}
        </button>
      </div>
      {shipment.expectedDeliveryDate && !shipment.actualDeliveryDate && (
        <span className="text-[10px] text-text-muted">
          Est. delivery: {fmtDate(shipment.expectedDeliveryDate)}
        </span>
      )}
    </div>
  );
}

function ShipmentCard({ shipment }) {
  return (
    <div className="bg-surface-800/50 rounded-lg border border-surface-700/50 p-3">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="text-xs text-text-muted">
          {shipment.provider || 'Shipment'} {shipment.shipmentNumber && `#${shipment.shipmentNumber}`}
        </div>
      </div>
      <TrackingBadge shipment={shipment} />
      {shipment.shipToAddress && (
        <div className="mt-2 text-[11px] text-text-muted flex items-start gap-1">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0 mt-0.5">
            <path d="M8 1C5.2 1 3 3.2 3 6c0 4 5 9 5 9s5-5 5-9c0-2.8-2.2-5-5-5z" />
            <circle cx="8" cy="6" r="1.5" />
          </svg>
          {shipment.shipToAddress}
        </div>
      )}
    </div>
  );
}

function OrderCard({ order, expanded, onToggle }) {
  const hasShipments = order.shipments.length > 0;
  // Use the first shipment as primary for the summary view
  const primaryShipment = hasShipments ? order.shipments[0] : null;

  return (
    <div className="card overflow-hidden">
      {/* Header — always visible */}
      <button
        className="w-full text-left px-4 py-3 hover:bg-surface-800/30 transition-colors"
        onClick={onToggle}
      >
        <div className="flex items-start justify-between gap-3 mb-2">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="font-display font-bold text-sm text-text-primary">
                {order.number}
              </span>
              {order.toNumber && (
                <span className="text-[10px] font-mono text-text-muted bg-surface-700 px-1.5 py-0.5 rounded">
                  TO: {order.toNumber}
                </span>
              )}
            </div>
            <div className="text-xs text-text-muted">{fmtDate(order.createdDate)}</div>
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0">
            <span className={`text-[10px] font-display font-semibold px-2 py-0.5 rounded-full border ${getPrStatusStyle(order.status)}`}>
              {order.status}
            </span>
            {primaryShipment && <TrackingBadge shipment={primaryShipment} />}
            {!primaryShipment && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full border bg-surface-700 text-text-muted border-surface-600">
                <span className="w-1.5 h-1.5 rounded-full bg-surface-500" />
                No Tracking
              </span>
            )}
          </div>
        </div>

        {/* Line items summary */}
        <div className="flex flex-wrap gap-1.5">
          {order.lineItems.map((li) => (
            <span key={li.id} className="text-[11px] bg-surface-800 text-text-secondary px-2 py-0.5 rounded border border-surface-700/50">
              {li.productCode || li.productName || 'Unknown part'}
              {li.quantityRequested > 1 && ` x${li.quantityRequested}`}
            </span>
          ))}
        </div>

        {/* Expand indicator */}
        <div className="flex justify-center mt-2">
          <svg
            width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
            className={`text-text-muted transition-transform ${expanded ? 'rotate-180' : ''}`}
          >
            <path d="M4 6l4 4 4-4" />
          </svg>
        </div>
      </button>

      {/* Expanded details */}
      {expanded && (
        <div className="border-t border-surface-700/50 px-4 py-3 space-y-3 animate-fade-up">
          {/* Delivery address */}
          {order.shipToAddress && (
            <div>
              <div className="text-[10px] font-display text-text-muted tracking-wider uppercase mb-1">Delivery Address</div>
              <div className="text-xs text-text-secondary">{order.shipToAddress}</div>
            </div>
          )}

          {/* Line items detail */}
          <div>
            <div className="text-[10px] font-display text-text-muted tracking-wider uppercase mb-1.5">Parts ({order.lineItems.length})</div>
            <div className="space-y-1.5">
              {order.lineItems.map((li) => (
                <div key={li.id} className="bg-surface-800/50 rounded-lg border border-surface-700/50 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-medium text-text-primary">{li.productName || 'Unknown'}</div>
                      {li.productCode && (
                        <div className="text-[11px] font-mono text-text-muted">{li.productCode}</div>
                      )}
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-text-secondary">Qty: {li.quantityRequested || 1}</div>
                      {li.status && (
                        <div className="text-[10px] text-text-muted">{li.status}</div>
                      )}
                    </div>
                  </div>
                  {(li.expectedShipDate || li.expectedReceiveDate) && (
                    <div className="flex gap-3 mt-1.5 text-[10px] text-text-muted">
                      {li.expectedShipDate && <span>Ship: {fmtDate(li.expectedShipDate)}</span>}
                      {li.expectedReceiveDate && <span>Receive: {fmtDate(li.expectedReceiveDate)}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Shipments */}
          {order.shipments.length > 0 && (
            <div>
              <div className="text-[10px] font-display text-text-muted tracking-wider uppercase mb-1.5">
                Shipments ({order.shipments.length})
              </div>
              <div className="space-y-2">
                {order.shipments.map((s) => (
                  <ShipmentCard key={s.id} shipment={s} />
                ))}
              </div>
            </div>
          )}

          {/* Contact info */}
          {(order.shippingContact || order.description) && (
            <div>
              {order.shippingContact && (
                <div className="text-xs text-text-muted">
                  Contact: {order.shippingContact}
                  {order.shippingContactPhone && ` (${order.shippingContactPhone})`}
                </div>
              )}
              {order.description && (
                <div className="text-xs text-text-muted mt-1">{order.description}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const STATUS_ORDER = ['Submitted', 'Pending Approval', 'Draft', 'Received'];

export default function PartsOrdersScreen() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState('All');
  const [expandedId, setExpandedId] = useState(null);
  const fetchOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await partsOrders.list();
      setOrders(data.orders || []);
    } catch (err) {
      setError(err.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  // Filter pills
  const statuses = ['All', ...new Set(orders.map(o => o.status).filter(Boolean))];

  // Build tracking status counts
  const trackingStatuses = ['All Tracking', 'Delivered', 'In Transit', 'Label Created', 'No Tracking'];

  const filtered = orders.filter((o) => {
    // Status filter
    if (activeFilter !== 'All' && !trackingStatuses.includes(activeFilter)) {
      if (o.status !== activeFilter) return false;
    }
    // Tracking status filter
    if (trackingStatuses.includes(activeFilter) && activeFilter !== 'All Tracking') {
      const primaryShipment = o.shipments[0];
      const ts = getTrackingStatus(primaryShipment);
      if (ts.label !== activeFilter) return false;
    }
    if (activeFilter === 'All Tracking') {
      // Show all - no filter
    }
    // Search
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    const searchFields = [
      o.number, o.toNumber, o.status, o.description, o.shipToAddress,
      ...o.lineItems.map(li => `${li.productName} ${li.productCode}`),
      ...o.shipments.map(s => s.trackingNumber),
    ];
    return searchFields.some(f => f && f.toLowerCase().includes(q));
  });

  return (
    <div className="flex flex-col gap-4 px-4 py-5">
      {/* Search */}
      <div className="relative">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted">
          <circle cx="7" cy="7" r="5" />
          <path d="M11 11l3.5 3.5" />
        </svg>
        <input
          type="text"
          placeholder="Search parts, tracking numbers..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="field-input pl-9 text-sm"
        />
      </div>

      {/* Filter pills — PR status */}
      <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
        {statuses.map((s) => (
          <button
            key={s}
            onClick={() => setActiveFilter(s)}
            className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-display font-medium border transition-colors ${
              activeFilter === s
                ? 'bg-accent/15 text-accent border-accent/30'
                : 'bg-surface-800 text-text-muted border-surface-700/50 hover:border-surface-600'
            }`}
          >
            {s}
            {s !== 'All' && (
              <span className="ml-1 opacity-60">
                {orders.filter(o => o.status === s).length}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Tracking status pills */}
      <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
        {trackingStatuses.map((ts) => {
          const count = ts === 'All Tracking'
            ? orders.length
            : orders.filter(o => getTrackingStatus(o.shipments[0]).label === ts).length;
          if (ts !== 'All Tracking' && count === 0) return null;
          const colors = {
            'All Tracking': 'bg-accent/15 text-accent border-accent/30',
            'Delivered': 'bg-ok/15 text-ok border-ok/30',
            'In Transit': 'bg-warn/15 text-warn border-warn/30',
            'Label Created': 'bg-signal/15 text-signal border-signal/30',
            'No Tracking': 'bg-surface-700 text-text-muted border-surface-600',
          };
          const isActive = activeFilter === ts;
          return (
            <button
              key={ts}
              onClick={() => setActiveFilter(ts)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-display font-medium border transition-colors ${
                isActive ? colors[ts] : 'bg-surface-800 text-text-muted border-surface-700/50 hover:border-surface-600'
              }`}
            >
              {ts} <span className="ml-1 opacity-60">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Results count */}
      <div className="flex items-center justify-between">
        <span className="text-xs text-text-muted font-display">
          {filtered.length} order{filtered.length !== 1 ? 's' : ''}
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={fetchOrders}
            disabled={loading}
            className="text-xs text-accent hover:underline font-display disabled:opacity-50"
          >
            {loading ? 'Loading...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="card p-3 border-signal/30 bg-signal/5">
          <p className="text-xs text-signal">{error}</p>
        </div>
      )}

      {/* Loading */}
      {loading && orders.length === 0 && (
        <div className="text-center py-12 text-text-muted text-sm">Loading parts orders...</div>
      )}

      {/* Empty state */}
      {!loading && filtered.length === 0 && (
        <div className="text-center py-12 text-text-muted text-sm">
          {search ? 'No matching orders' : 'No parts orders found'}
        </div>
      )}

      {/* Order cards */}
      <div className="space-y-3">
        {filtered.map((order) => (
          <OrderCard
            key={order.id}
            order={order}
            expanded={expandedId === order.id}
            onToggle={() => setExpandedId(expandedId === order.id ? null : order.id)}
                     />
        ))}
      </div>
    </div>
  );
}
