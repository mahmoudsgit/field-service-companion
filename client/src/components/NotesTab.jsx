import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import VoiceModal from './VoiceModal';
import ConfirmModal from './ConfirmModal';
import { NOTE_TEMPLATES, renderTemplate } from '../utils/noteTemplates';

export default function NotesTab() {
  const { activeDraft, addNote, updateNote, deleteNote } = useApp();
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editingText, setEditingText] = useState('');
  const editTextareaRef = useRef(null);

  function autoGrow(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }

  // Size the edit textarea to its content when it opens.
  useEffect(() => {
    if (editingId && editTextareaRef.current) autoGrow(editTextareaRef.current);
  }, [editingId]);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [manualText, setManualText] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [templatePrompt, setTemplatePrompt] = useState(null); // { template, serial }

  const notes = activeDraft?.notes || [];

  function handleTemplatePick(template) {
    if (template.body.includes('{{INSTRUMENT}}')) {
      setTemplatePrompt({ template, serial: template.instrumentPlaceholder || '' });
      return;
    }
    addNote('', renderTemplate(template));
  }

  function confirmTemplate() {
    if (!templatePrompt) return;
    const text = renderTemplate(templatePrompt.template, { instrumentSerial: templatePrompt.serial });
    addNote('', text);
    setTemplatePrompt(null);
  }

  function handleVoiceSave(cleanedText) {
    addNote('', cleanedText);
    setVoiceOpen(false);
  }

  function handleManualSave() {
    if (!manualText.trim()) return;
    addNote(manualText, manualText);
    setManualText('');
    setShowManual(false);
  }

  function startEdit(note) {
    setEditingId(note.id);
    setEditingText(note.cleanedText);
  }

  function saveEdit() {
    updateNote(editingId, { cleanedText: editingText });
    setEditingId(null);
  }

  function handleDelete(noteId) {
    deleteNote(noteId);
  }

  function formatTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  function renderNote(note) {
    return (
      <div key={note.id} className="card p-4 animate-fade-up">
        {editingId === note.id ? (
          <div className="flex flex-col gap-3">
            <textarea
              ref={editTextareaRef}
              className="field-input min-h-[240px] resize-y leading-relaxed"
              value={editingText}
              onChange={(e) => {
                setEditingText(e.target.value);
                autoGrow(e.target);
              }}
              autoFocus
            />
            <div className="flex gap-2">
              <button className="btn-primary flex-1" onClick={saveEdit}>
                Save
              </button>
              <button className="btn-ghost" onClick={() => setEditingId(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            {note.source === 'salesforce' && (
              <div className="mb-2">
                <span className="text-[9px] font-display font-bold px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/20 uppercase tracking-wider">From Salesforce</span>
              </div>
            )}
            <p className="text-text-primary text-base font-body leading-relaxed whitespace-pre-wrap">
              {note.cleanedText || note.text || ''}
            </p>
            <div className="flex items-center justify-between mt-3 pt-3 border-t border-surface-700/50">
              <span className="text-xs font-display text-text-muted tracking-wider">{formatTime(note.createdAt)}</span>
              {note.source !== 'salesforce' && (
              <div className="flex gap-1">
                <button
                  className="btn-ghost text-sm px-3 py-2"
                  onClick={() => startEdit(note)}
                >
                  Edit
                </button>
                <button
                  className="btn-ghost text-sm px-3 py-2 text-danger"
                  onClick={() => setDeleteTarget(note.id)}
                >
                  Delete
                </button>
              </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 pb-32">
      {/* Add buttons */}
      <div className="flex gap-3">
        <button
          className="btn-primary flex-1 py-4"
          onClick={() => setVoiceOpen(true)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
            <path d="M3.5 6.5a.5.5 0 0 1 1 0v1a3.5 3.5 0 0 0 7 0v-1a.5.5 0 0 1 1 0v1a4.5 4.5 0 0 1-4 4.473V14h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-2.027A4.5 4.5 0 0 1 3.5 7.5v-1z" />
          </svg>
          Voice Note
        </button>
        <button
          className="btn-secondary flex-1"
          onClick={() => setShowManual((v) => !v)}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M10 1.5l2.5 2.5M1 13l.8-3.2L10.3 1.3a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L4.2 12.2 1 13z" />
          </svg>
          Type Note
        </button>
      </div>

      {/* Quick templates */}
      <div className="flex flex-col gap-1.5">
        <span className="text-text-muted text-[10px] font-display uppercase tracking-wider">Default Notes</span>
        <div className="grid grid-cols-2 gap-2">
          {NOTE_TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              className="text-[11px] font-display font-semibold px-3 py-2 rounded-lg border uppercase tracking-wider transition-colors bg-surface-700/40 text-text-secondary border-surface-600 hover:bg-accent/10 hover:text-accent hover:border-accent/30"
              onClick={() => handleTemplatePick(t)}
            >
              + {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Manual text entry */}
      {showManual && (
        <div className="card p-4 flex flex-col gap-3 animate-fade-up border-accent/20">
          <label className="field-label">Type your note</label>
          <textarea
            className="field-input min-h-[120px] resize-none"
            placeholder="Describe the work performed, findings, actions taken..."
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            autoFocus
          />
          <div className="flex gap-3">
            <button
              className="btn-primary flex-1"
              onClick={handleManualSave}
              disabled={!manualText.trim()}
            >
              Add Note
            </button>
            <button className="btn-ghost" onClick={() => setShowManual(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Notes list */}
      {notes.length > 0 ? (
        <div className="flex flex-col gap-3">
          <h3 className="section-heading">
            Work Notes ({notes.length})
          </h3>

          {notes.map(renderNote)}
        </div>
      ) : (
        <div className="text-center py-12 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <rect x="3" y="2" width="10" height="12" rx="1.5" />
              <path d="M6 5h4M6 8h4M6 11h2" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No notes yet</p>
          <p className="text-sm mt-1 text-text-muted">Tap Voice Note or Type Note to begin</p>
        </div>
      )}

      {voiceOpen && (
        <VoiceModal
          title="Work Notes"
          context="flow cytometer field service work notes"
          onSave={handleVoiceSave}
          onCancel={() => setVoiceOpen(false)}
        />
      )}

      {deleteTarget && (
        <ConfirmModal
          title="Delete Note?"
          message="This note will be permanently removed."
          confirmLabel="Delete"
          confirmClass="btn-danger"
          onConfirm={() => {
            handleDelete(deleteTarget);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {templatePrompt && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-6" onClick={() => setTemplatePrompt(null)}>
          <div
            className="bg-surface-900 rounded-2xl w-full max-w-sm border border-surface-700 overflow-hidden animate-fade-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6 flex flex-col gap-4">
              <h3 className="font-display font-bold text-text-primary text-lg tracking-wide">
                {templatePrompt.template.label} Template
              </h3>
              <p className="text-text-secondary text-sm">
                Enter the instrument serial. The template will be inserted as a new note — you can still edit it afterward.
              </p>
              <div>
                <label className="field-label">Instrument Serial</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="XF1085"
                  value={templatePrompt.serial}
                  onChange={(e) => setTemplatePrompt({ ...templatePrompt, serial: e.target.value })}
                  autoFocus
                />
              </div>
              <div className="flex gap-2">
                <button className="btn-primary flex-1" onClick={confirmTemplate}>
                  Insert Template
                </button>
                <button className="btn-ghost" onClick={() => setTemplatePrompt(null)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
