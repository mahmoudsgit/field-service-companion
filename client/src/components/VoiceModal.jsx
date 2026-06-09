import React, { useEffect, useRef } from 'react';
import { useSpeech } from '../hooks/useSpeech';
import { claude } from '../utils/api';

export default function VoiceModal({ onSave, onCancel, context = 'field service notes', title = 'Voice Input' }) {
  const { isListening, displayText, transcript, error, isSupported, start, stop, reset } =
    useSpeech();

  const [phase, setPhase] = React.useState('idle');
  const [cleanedText, setCleanedText] = React.useState('');
  const [editedText, setEditedText] = React.useState('');
  const [cleanError, setCleanError] = React.useState(null);
  const textAreaRef = useRef(null);

  useEffect(() => {
    if (!isSupported) setPhase('unsupported');
  }, [isSupported]);

  // When recording stops (user pressed stop), wait a short moment
  // to distinguish a real stop from an auto-restart flicker
  const wasListening = useRef(false);
  const stopTimerRef = useRef(null);
  useEffect(() => {
    if (wasListening.current && !isListening && phase === 'recording') {
      // Delay to allow auto-restart to kick in
      stopTimerRef.current = setTimeout(() => {
        // Still not listening after the grace period — user really stopped
        if (transcript.trim()) {
          handleClean(transcript);
        } else {
          setPhase('idle');
        }
      }, 500);
    } else if (isListening && stopTimerRef.current) {
      // Restarted — cancel the pending transition
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    wasListening.current = isListening;
    return () => {
      if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    };
  }, [isListening]);

  async function handleClean(raw) {
    setPhase('cleaning');
    setCleanError(null);
    try {
      const { cleanedText: cleaned } = await claude.cleanNotes(raw);
      setCleanedText(cleaned);
      setEditedText(cleaned);
      setPhase('review');
      setTimeout(() => textAreaRef.current?.focus(), 100);
    } catch (err) {
      setCleanError(err.message);
      setCleanedText(raw);
      setEditedText(raw);
      setPhase('review');
    }
  }

  function handleStartStop() {
    if (isListening) {
      stop();
      setPhase('recording');
    } else {
      reset();
      setPhase('recording');
      start();
    }
  }

  function handleRetry() {
    reset();
    setCleanedText('');
    setEditedText('');
    setCleanError(null);
    setPhase('idle');
  }

  function handleSave() {
    onSave(editedText, transcript);
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface-950 text-text-primary">
      {/* Header */}
      <div className="flex items-center justify-between px-5 pt-safe-top pt-4 pb-4 border-b border-surface-700">
        <h2 className="text-lg font-display font-bold tracking-wide uppercase">{title}</h2>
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
        {/* Unsupported browser */}
        {phase === 'unsupported' && (
          <div className="text-center py-10">
            <div className="w-16 h-16 rounded-full bg-warn/10 flex items-center justify-center mx-auto mb-4">
              <svg width="24" height="24" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-warn">
                <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
                <path d="M3.5 6.5a.5.5 0 0 1 1 0v1a3.5 3.5 0 0 0 7 0v-1a.5.5 0 0 1 1 0v1a4.5 4.5 0 0 1-4 4.473V14h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-2.027A4.5 4.5 0 0 1 3.5 7.5v-1z" />
              </svg>
            </div>
            <p className="text-warn font-display font-semibold text-sm tracking-wide mb-2 uppercase">
              Speech not supported
            </p>
            <p className="text-text-muted text-sm">
              Use Chrome or Edge on Android. Safari on iOS has limited support.
            </p>
            <p className="text-text-muted text-sm mt-3">Type your note below instead:</p>
            <textarea
              className="field-input mt-4 min-h-[120px] resize-none"
              placeholder="Type your notes here..."
              value={editedText}
              onChange={(e) => setEditedText(e.target.value)}
            />
          </div>
        )}

        {/* Idle */}
        {phase === 'idle' && (
          <div className="text-center py-8">
            <p className="text-text-muted font-display text-[11px] uppercase tracking-[0.2em] mb-2">
              {context}
            </p>
            <p className="text-text-secondary mt-4">Tap the mic to start speaking</p>
          </div>
        )}

        {/* Recording */}
        {phase === 'recording' && (
          <div className="flex-1">
            <p className="text-accent font-display font-semibold text-xs uppercase tracking-[0.15em] mb-3">
              {isListening ? 'Listening...' : 'Processing...'}
            </p>
            <div className="bg-surface-800 rounded-lg p-4 min-h-[120px] text-text-primary text-base leading-relaxed border border-surface-700">
              {displayText || (
                <span className="text-text-muted italic">Start speaking - transcription appears here</span>
              )}
            </div>
          </div>
        )}

        {/* Cleaning */}
        {phase === 'cleaning' && (
          <div className="text-center py-10">
            <div className="inline-block w-10 h-10 border-3 border-accent border-t-transparent rounded-full animate-spin mb-4" />
            <p className="text-text-secondary font-display text-sm tracking-wide">Cleaning up notes with AI...</p>
          </div>
        )}

        {/* Review */}
        {phase === 'review' && (
          <div className="flex flex-col gap-4 animate-fade-up">
            {cleanError && (
              <div className="bg-warn/10 border border-warn/20 rounded-lg p-3 text-warn text-sm">
                AI cleanup unavailable ({cleanError}) - showing original transcript.
              </div>
            )}

            <div>
              <p className="field-label mb-2">
                Cleaned text - review and edit
              </p>
              <textarea
                ref={textAreaRef}
                className="field-input min-h-[160px] resize-none leading-relaxed"
                value={editedText}
                onChange={(e) => setEditedText(e.target.value)}
              />
            </div>

            {transcript && transcript !== editedText && (
              <details className="text-xs text-text-muted">
                <summary className="cursor-pointer hover:text-text-secondary font-display uppercase tracking-wider">Show original transcript</summary>
                <p className="mt-2 bg-surface-800 rounded-lg p-3 text-text-muted leading-relaxed border border-surface-700">
                  {transcript}
                </p>
              </details>
            )}
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 text-danger text-sm">
            {error}
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="px-5 pb-safe-bottom pb-6 pt-4 border-t border-surface-700 flex flex-col gap-3">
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
              onClick={handleSave}
              disabled={!editedText.trim()}
            >
              Save Note
            </button>
            <button className="btn-ghost text-text-muted" onClick={handleRetry}>
              Re-record
            </button>
          </>
        )}

        {phase === 'unsupported' && (
          <button
            className="btn-primary py-4"
            onClick={() => onSave(editedText, editedText)}
            disabled={!editedText.trim()}
          >
            Save Note
          </button>
        )}
      </div>
    </div>
  );
}
