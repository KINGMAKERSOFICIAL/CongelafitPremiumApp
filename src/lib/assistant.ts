import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './api';
import { useAuth } from './auth';

export interface AssistantStatus {
  enabled: boolean;
  remaining: number;
  limit: number;
}

export interface AskReply {
  answer: string;
  remaining: number;
  limit: number;
}

const TTL_MS = 60_000;
let cache: { uid: string; at: number; value: AssistantStatus } | null = null;

/** O assistente só aparece quando o Admin ligou e configurou a IA. Sem rede ou com erro: escondido. */
export function useAssistantStatus() {
  const { user } = useAuth();
  const uid = user?.id ?? '';
  const [status, setStatus] = useState<AssistantStatus | null>(
    cache && cache.uid === uid ? cache.value : null,
  );
  const [loading, setLoading] = useState(!status);

  const refresh = useCallback(async () => {
    if (!uid) return;
    try {
      const value = await apiFetch<AssistantStatus>('/api/assistant/status');
      cache = { uid, at: Date.now(), value };
      setStatus(value);
    } catch {
      setStatus((cur) => cur ?? { enabled: false, remaining: 0, limit: 0 });
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    if (cache && cache.uid === uid && Date.now() - cache.at < TTL_MS) {
      setStatus(cache.value);
      setLoading(false);
      return;
    }
    void refresh();
  }, [uid, refresh]);

  const setRemaining = useCallback(
    (remaining: number) => {
      setStatus((cur) => {
        if (!cur) return cur;
        const next = { ...cur, remaining };
        if (cache && cache.uid === uid) cache = { ...cache, value: next };
        return next;
      });
    },
    [uid],
  );

  return { status, loading, refresh, setRemaining };
}

export function askAssistantApi(body: {
  question: string;
  context: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<AskReply> {
  return apiFetch<AskReply>('/api/assistant/ask', { method: 'POST', body: JSON.stringify(body) });
}
