import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard, formatCopyFeedback } from './clipboard.js';

interface CopyFeedbackState {
  readonly copied: boolean;
  readonly copyFailed: boolean;
  readonly copyTip: string;
  readonly copy: (text: string) => Promise<void>;
  readonly reset: () => void;
}

export function useCopyFeedback(): CopyFeedbackState {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copyTip, setCopyTip] = useState('');
  const lastTipRef = useRef('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const reset = (): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCopied(false);
    setCopyFailed(false);
    setCopyTip('');
  };

  const copy = async (text: string): Promise<void> => {
    const ok = await copyTextToClipboard(text);
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    const msg = formatCopyFeedback(ok, lastTipRef.current);
    lastTipRef.current = msg;
    setCopied(ok);
    setCopyFailed(!ok);
    setCopyTip(msg);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
      setCopyTip('');
    }, 2000);
  };

  return { copied, copyFailed, copyTip, copy, reset };
}
