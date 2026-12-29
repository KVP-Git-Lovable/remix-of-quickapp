import { useCallback, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import {
  sanitiseParsedFeedback,
  type JointSalesFeedbackFields,
} from '@/lib/jointSalesFeedback/fields';

/**
 * Speak the joint visit feedback instead of tapping through fourteen fields.
 *
 * Capture uses the browser's own speech recognition, the same as voice order
 * entry — no audio ever leaves the device, only the text. The text goes to
 * parse-joint-sales-feedback, and whatever comes back is checked against the
 * form's real options here before the caller is allowed to see it.
 *
 * Only fields the rep actually spoke about come back, so the caller merges
 * rather than replaces: a field answered by hand and not mentioned aloud keeps
 * its answer.
 */

interface UseVoiceFeedbackFill {
  isRecording: boolean;
  isProcessing: boolean;
  transcript: string;
  isSupported: boolean;
  error: string | null;
  start: () => void;
  stop: () => void;
  reset: () => void;
}

export function useVoiceFeedbackFill(
  onFields: (fields: JointSalesFeedbackFields, transcript: string) => void,
): UseVoiceFeedbackFill {
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const finalTextRef = useRef('');
  // Set when the user stops on purpose, so the natural onend that follows does
  // not try to parse a second time.
  const handledRef = useRef(false);

  const SpeechRecognition =
    typeof window !== 'undefined'
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : undefined;
  const isSupported = !!SpeechRecognition;

  const parse = useCallback(
    async (text: string) => {
      const spoken = text.trim();
      if (!spoken) {
        setError('Nothing was recorded. Try again and speak a little closer to the phone.');
        return;
      }

      setIsProcessing(true);
      setError(null);
      try {
        const { data, error: fnError } = await supabase.functions.invoke(
          'parse-joint-sales-feedback',
          { body: { transcript: spoken } },
        );
        if (fnError) throw fnError;
        if (!data?.success) throw new Error(data?.error || 'That recording could not be read.');

        // Validated here too, not only in the function: this is the last point
        // before the values reach the form.
        const fields = sanitiseParsedFeedback(data.fields);
        onFields(fields, spoken);
      } catch (e: any) {
        setError(e?.message ?? 'That recording could not be read.');
      } finally {
        setIsProcessing(false);
      }
    },
    [onFields],
  );

  const start = useCallback(() => {
    if (!isSupported) {
      setError('This browser cannot record speech. Chrome on Android, or Safari on iOS, can.');
      return;
    }

    setError(null);
    setTranscript('');
    finalTextRef.current = '';
    handledRef.current = false;

    const recognition = new SpeechRecognition();
    // Indian English: the same setting voice order entry uses, and it copes
    // with the Hindi and Kannada words that get mixed in.
    recognition.lang = 'en-IN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => setIsRecording(true);

    recognition.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const chunk = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalTextRef.current += `${chunk} `;
        else interim += chunk;
      }
      setTranscript((finalTextRef.current + interim).trim());
    };

    recognition.onerror = (event: any) => {
      setIsRecording(false);
      if (event.error === 'no-speech') {
        setError('I did not hear anything. Try again.');
      } else if (event.error === 'not-allowed') {
        setError('Microphone access is blocked. Allow it for this site and try again.');
      } else if (event.error !== 'aborted') {
        setError(`Recording stopped: ${event.error}`);
      }
    };

    recognition.onend = () => {
      setIsRecording(false);
      if (handledRef.current) return;
      handledRef.current = true;
      void parse(finalTextRef.current);
    };

    recognitionRef.current = recognition;
    recognition.start();
  }, [isSupported, SpeechRecognition, parse]);

  const stop = useCallback(() => {
    // stop() fires onend, which does the parsing — so this does not parse
    // itself, or the transcript would be sent twice.
    recognitionRef.current?.stop();
    setIsRecording(false);
  }, []);

  const reset = useCallback(() => {
    setTranscript('');
    setError(null);
    finalTextRef.current = '';
  }, []);

  return { isRecording, isProcessing, transcript, isSupported, error, start, stop, reset };
}
