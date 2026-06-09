import { useState, useRef, useCallback, useEffect } from 'react';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

export function useSpeech() {
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [error, setError] = useState(null);
  const [isSupported] = useState(() => !!SR);

  const recognitionRef = useRef(null);
  const finalRef = useRef('');
  // true while the user wants recording active (until they press stop)
  const wantListeningRef = useRef(false);

  const destroyRecognition = useCallback(() => {
    if (recognitionRef.current) {
      recognitionRef.current.onstart = null;
      recognitionRef.current.onresult = null;
      recognitionRef.current.onerror = null;
      recognitionRef.current.onend = null;
      try { recognitionRef.current.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
    }
  }, []);

  const startRecognition = useCallback(() => {
    if (!SR) return;

    destroyRecognition();

    const recognition = new SR();
    recognitionRef.current = recognition;

    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => setIsListening(true);

    recognition.onresult = (event) => {
      let interim = '';
      let final = finalRef.current;

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          final += (final ? ' ' : '') + result[0].transcript;
        } else {
          interim += result[0].transcript;
        }
      }

      finalRef.current = final;
      setTranscript(final);
      setInterimTranscript(interim);
    };

    recognition.onerror = (event) => {
      if (event.error === 'no-speech') return;
      if (event.error === 'aborted') return;
      // Network errors or other transient issues — don't kill recording intent
      if (event.error === 'network') return;
      setError(`Microphone error: ${event.error}`);
      wantListeningRef.current = false;
      setIsListening(false);
    };

    recognition.onend = () => {
      // Auto-restart if the user hasn't manually stopped
      if (wantListeningRef.current) {
        try {
          recognition.start();
          return;
        } catch {
          // If restart fails, try creating a fresh instance after a short delay
          setTimeout(() => {
            if (wantListeningRef.current) {
              startRecognition();
            }
          }, 300);
          return;
        }
      }
      setIsListening(false);
      setInterimTranscript('');
    };

    recognition.start();
  }, [destroyRecognition]);

  const stop = useCallback(() => {
    wantListeningRef.current = false;
    if (recognitionRef.current) {
      recognitionRef.current.stop();
    }
  }, []);

  const start = useCallback(() => {
    if (!SR) {
      setError('Speech recognition is not supported in this browser. Try Chrome on Android.');
      return;
    }
    if (wantListeningRef.current) {
      stop();
      return;
    }

    setError(null);
    setTranscript('');
    setInterimTranscript('');
    finalRef.current = '';
    wantListeningRef.current = true;

    startRecognition();
  }, [stop, startRecognition]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      destroyRecognition();
    };
  }, [destroyRecognition]);

  const reset = useCallback(() => {
    setTranscript('');
    setInterimTranscript('');
    setError(null);
    finalRef.current = '';
  }, []);

  return {
    isListening,
    transcript,
    interimTranscript,
    displayText: transcript + (interimTranscript ? ' ' + interimTranscript : ''),
    error,
    isSupported,
    start,
    stop,
    reset,
  };
}
