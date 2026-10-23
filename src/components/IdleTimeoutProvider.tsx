'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { IdleSessionGuard } from '@/domain/auth/idle-timer';

interface IdleTimeoutContextValue {
  remainingSeconds: number;
  lockNow: (customReason?: string) => void;
  recordActivity: () => void;
}

const IdleTimeoutContext = createContext<IdleTimeoutContextValue>({
  remainingSeconds: 180,
  lockNow: () => {},
  recordActivity: () => {},
});

export function useIdleTimeout(): IdleTimeoutContextValue {
  return useContext(IdleTimeoutContext);
}

interface IdleTimeoutProviderProps {
  timeoutMs?: number;
  isAuthenticated: boolean;
  onBeforeLock?: () => void;
  onIdleLock: (reason: string) => void;
  children: React.ReactNode;
}

export function IdleTimeoutProvider({
  timeoutMs = 3 * 60 * 1000,
  isAuthenticated,
  onBeforeLock,
  onIdleLock,
  children,
}: IdleTimeoutProviderProps) {
  const guardRef = useRef<IdleSessionGuard>(new IdleSessionGuard(timeoutMs));
  const [remainingSeconds, setRemainingSeconds] = useState<number>(
    Math.ceil(timeoutMs / 1000)
  );

  const recordActivity = useCallback(() => {
    guardRef.current.recordActivity(Date.now());
  }, []);

  const lockNow = useCallback(
    (
      customReason = 'Sesi dikunci otomatis demi keamanan. Masukkan PIN untuk melanjutkan.'
    ) => {
      if (onBeforeLock) {
        onBeforeLock();
      }
      onIdleLock(customReason);
    },
    [onBeforeLock, onIdleLock]
  );

  useEffect(() => {
    guardRef.current = new IdleSessionGuard(timeoutMs, Date.now());
    setRemainingSeconds(Math.ceil(timeoutMs / 1000));
  }, [timeoutMs, isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return;

    const handleUserActivity = () => {
      guardRef.current.recordActivity(Date.now());
    };

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'scroll',
    ];

    for (const evt of events) {
      window.addEventListener(evt, handleUserActivity, { passive: true });
    }

    const interval = window.setInterval(() => {
      const now = Date.now();
      const remMs = guardRef.current.getRemainingMs(now);
      setRemainingSeconds(Math.ceil(remMs / 1000));

      if (guardRef.current.checkExpired(now)) {
        if (onBeforeLock) {
          onBeforeLock();
        }
        onIdleLock(
          'Sesi dikunci otomatis demi keamanan. Masukkan PIN untuk melanjutkan.'
        );
      }
    }, 1000);

    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, handleUserActivity);
      }
      window.clearInterval(interval);
    };
  }, [isAuthenticated, onBeforeLock, onIdleLock]);

  return (
    <IdleTimeoutContext.Provider
      value={{ remainingSeconds, lockNow, recordActivity }}
    >
      {children}
    </IdleTimeoutContext.Provider>
  );
}
