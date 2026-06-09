import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { sf } from '../utils/api';

const EMPTY_GROUP = { area: '', subIssue: '', detail: '', resolution: '' };

const hasValues = (g) => !!(g && (g.area || g.subIssue || g.detail || g.resolution));

function groupSummary(g) {
  return [g.area, g.subIssue, g.detail].filter(Boolean).join(' → ');
}

function Dropdown({ label, value, options, onChange }) {
  // Keep a stale/SF-only value selectable even if it's no longer in the picklist
  const list = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-display font-semibold text-text-secondary uppercase tracking-wider">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-surface-800 border border-surface-600 rounded-lg px-2.5 py-2 text-sm text-text-primary w-full"
      >
        <option value="">— none —</option>
        {list.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}

function GroupEditor({ title, group, opts, onChange }) {
  const subIssues = group.area ? opts.subIssuesByArea[group.area] || [] : [];
  const details = group.subIssue ? opts.detailsBySubIssue[group.subIssue] || [] : [];
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-[10px] font-display font-bold text-text-muted uppercase tracking-[0.15em]">{title}</p>
      <Dropdown label="Affected Area" value={group.area} options={opts.areas} onChange={(v) => onChange('area', v)} />
      {group.area && subIssues.length > 0 && (
        <Dropdown label="Sub Issue" value={group.subIssue} options={subIssues} onChange={(v) => onChange('subIssue', v)} />
      )}
      {group.subIssue && details.length > 0 && (
        <Dropdown label="Detail" value={group.detail} options={details} onChange={(v) => onChange('detail', v)} />
      )}
      <Dropdown label="Resolution" value={group.resolution} options={opts.resolutions} onChange={(v) => onChange('resolution', v)} />
    </div>
  );
}

// Collapsible "Affected Areas" strip on the WO page. Cascading dropdowns mirror
// Salesforce's dependent picklists (areas without sub issues simply show none).
// Selections live on the draft (submit picks them up); Save writes immediately.
export default function AffectedAreasPanel() {
  const { activeDraft, updateDraft } = useApp();
  const [expanded, setExpanded] = useState(false);
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState(''); // '' | 'saved' | 'error:...'
  const [showGroup2, setShowGroup2] = useState(false);
  const [sfLoaded, setSfLoaded] = useState(false);
  const [prefillError, setPrefillError] = useState('');
  const [prefillRetry, setPrefillRetry] = useState(0);

  const groups =
    activeDraft?.affectedAreas?.length >= 2
      ? activeDraft.affectedAreas
      : [{ ...EMPTY_GROUP }, { ...EMPTY_GROUP }];

  // Load picklist options when first expanded (server caches the describe ~1h)
  useEffect(() => {
    if (!expanded || options) return;
    setOptionsError('');
    sf.affectedAreaOptions()
      .then(setOptions)
      .catch((e) => setOptionsError(e.message));
  }, [expanded, options]);

  // Prefill from Salesforce once per WO open — only when the draft has no
  // local selections, so local edits are never overwritten.
  // SAFETY: editing/saving stays locked until this succeeds (sfLoaded). A
  // failed prefill must NOT unlock — otherwise a Save of an empty form would
  // null out values that exist in Salesforce but were never fetched.
  useEffect(() => {
    if (!activeDraft?.sfRecordId || sfLoaded) return;
    if (groups.some(hasValues)) {
      // Draft already has values — they could only have come from a previous
      // successful prefill (or the user), so SF state is accounted for.
      if (hasValues(groups[1])) setShowGroup2(true);
      setSfLoaded(true);
      return;
    }
    let cancelled = false;
    setPrefillError('');
    sf.getAffectedAreas(activeDraft.sfRecordId)
      .then((data) => {
        if (cancelled) return; // WO changed while in flight — don't touch the new draft
        const gs = (data.groups || []).slice(0, 2);
        while (gs.length < 2) gs.push({ ...EMPTY_GROUP });
        if (gs.some(hasValues)) updateDraft({ affectedAreas: gs });
        if (hasValues(gs[1])) setShowGroup2(true);
        setSfLoaded(true);
      })
      .catch((e) => {
        if (cancelled) return;
        setPrefillError(e.message || 'request failed');
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDraft?.sfRecordId, sfLoaded, prefillRetry]);

  if (!activeDraft) return null;

  const setGroupField = (gi, key, value) => {
    const next = groups.map((g, i) => (i === gi ? { ...g, [key]: value } : g));
    if (key === 'area') {
      next[gi].subIssue = '';
      next[gi].detail = '';
    }
    if (key === 'subIssue') {
      next[gi].detail = '';
    }
    updateDraft({ affectedAreas: next });
    setSaveState('');
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveState('');
    try {
      await sf.saveAffectedAreas(activeDraft.sfRecordId, groups);
      setSaveState('saved');
    } catch (e) {
      setSaveState(`error:${e.message}`);
    }
    setSaving(false);
  };

  const summary = groups.map(groupSummary).filter(Boolean).join('  •  ');

  return (
    <div className="shrink-0 border-b border-surface-700/50 bg-surface-900/50">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-4 py-2.5 text-left"
      >
        <span className="text-[10px] font-display font-bold text-text-secondary uppercase tracking-[0.15em]">
          Affected Areas
        </span>
        <span className="flex items-center gap-2 min-w-0">
          {!expanded && summary && (
            <span className="text-xs text-accent/80 truncate max-w-[200px]">{summary}</span>
          )}
          <svg
            width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
            className={`text-text-muted transition-transform shrink-0 ${expanded ? 'rotate-180' : ''}`}
          >
            <path d="M3 4.5l3 3 3-3" />
          </svg>
        </span>
      </button>

      {expanded && (
        <div className="px-4 pb-4 flex flex-col gap-4">
          {prefillError ? (
            <button
              onClick={() => { setPrefillError(''); setPrefillRetry((n) => n + 1); }}
              className="text-danger text-xs text-left underline"
            >
              Couldn't load current values from Salesforce ({prefillError}) — tap to retry.
              Editing is locked until they load, so nothing in SF gets overwritten blindly.
            </button>
          ) : optionsError ? (
            <button
              onClick={() => { setOptionsError(''); setOptions(null); }}
              className="text-danger text-xs text-left underline"
            >
              Couldn't load options ({optionsError}) — tap to retry
            </button>
          ) : !options || !sfLoaded ? (
            <div className="flex items-center gap-2 text-text-muted text-xs">
              <span className="w-3.5 h-3.5 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
              Loading...
            </div>
          ) : (
            <>
              <GroupEditor
                title="Affected Area 1"
                group={groups[0]}
                opts={options.groups[0]}
                onChange={(key, v) => setGroupField(0, key, v)}
              />
              {showGroup2 ? (
                <GroupEditor
                  title="Affected Area 2"
                  group={groups[1]}
                  opts={options.groups[1] || options.groups[0]}
                  onChange={(key, v) => setGroupField(1, key, v)}
                />
              ) : (
                <button
                  onClick={() => setShowGroup2(true)}
                  className="self-start text-[10px] font-display font-semibold uppercase tracking-wider text-accent hover:bg-accent/10 rounded px-1.5 py-1"
                >
                  + Add area 2
                </button>
              )}

              <div className="flex items-center gap-3">
                <button
                  onClick={handleSave}
                  disabled={saving || !sfLoaded || !activeDraft.sfRecordId}
                  className="btn-primary px-5 py-2 text-xs disabled:opacity-40"
                >
                  {saving ? 'Saving...' : 'Save to Salesforce'}
                </button>
                {saveState === 'saved' && (
                  <span className="text-emerald-400 text-xs font-display">✓ Saved</span>
                )}
                {saveState.startsWith('error:') && (
                  <span className="text-danger text-xs">{saveState.slice(6)}</span>
                )}
              </div>
              <p className="text-[10px] text-text-muted">
                Selections also save with the normal job submit.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
