import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Check, Copy, Send, Sparkles, Trash2, X } from 'lucide-react';
import { askPkAiChat } from '../lib/aiService';
import { useToast } from './ToastProvider';

export interface AiTurn {
  id: string;
  role: 'user' | 'model';
  text: string;
  createdAt: number;
}

interface AIAssistantPanelProps {
  myUid: string;
  myDisplayName: string;
  onClose: () => void;
  onSaveToNotes?: (text: string) => Promise<void>;
}

const QUICK_PROMPTS = [
  'Buatkan balasan chat yang sopan untuk izin terlambat hadir',
  'Terjemahkan ke Bahasa Inggris yang natural: "Maaf baru sempat balas"',
  'Berikan 3 ide caption status yang keren dan positif',
  'Jelaskan secara singkat cara kerja enkripsi end-to-end',
];

export const AIAssistantPanel: React.FC<AIAssistantPanelProps> = ({
  myUid,
  myDisplayName,
  onClose,
  onSaveToNotes,
}) => {
  const { showToast } = useToast();
  const storageKey = `pk_chat_ai_history_${myUid}`;
  const [turns, setTurns] = useState<AiTurn[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage error
    }
    return [];
  });
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(turns.slice(-40)));
    } catch {
      // Ignore storage error
    }
  }, [turns, storageKey]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns.length, loading]);

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean || loading) return;

    const userTurn: AiTurn = {
      id: crypto.randomUUID(),
      role: 'user',
      text: clean,
      createdAt: Date.now(),
    };
    const nextTurns = [...turns, userTurn];
    setTurns(nextTurns);
    setInput('');
    setLoading(true);

    try {
      const reply = await askPkAiChat(
        clean,
        turns.slice(-10).map((t) => ({ role: t.role, text: t.text }))
      );
      setTurns((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'model',
          text: reply,
          createdAt: Date.now(),
        },
      ]);
    } catch (err: any) {
      showToast(err?.message || 'Gagal menghubungi PK AI', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleClear = () => {
    setTurns([]);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Ignore
    }
    showToast('Riwayat obrolan PK AI dibersihkan', 'info');
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-xl h-[86dvh] max-h-[680px] rounded-3xl bg-white dark:bg-[#111820] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-emerald-50/60 dark:bg-emerald-950/20">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                PK AI · Asisten Pintar Gratis
              </h3>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 truncate">
                Tanya jawab, terjemahan, ringkasan, dan ide balasan cepat
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {turns.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                className="p-2 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-white/70 dark:hover:bg-slate-800 transition-colors"
                title="Bersihkan riwayat"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-500 hover:bg-white/70 dark:hover:bg-slate-800 transition-colors"
              aria-label="Tutup PK AI"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Chat Body */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-3 pk-chat-wallpaper">
          {turns.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center mb-3">
                <Sparkles className="w-6 h-6" />
              </div>
              <h4 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Halo, {myDisplayName}!
              </h4>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 max-w-sm">
                Saya PK AI. Pilih salah satu contoh cepat di bawah atau ketik pertanyaan apa saja.
              </p>
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2 w-full">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendPrompt(q)}
                    className="text-left p-3 rounded-2xl bg-white/95 dark:bg-[#1A242D] border border-slate-200 dark:border-slate-800 hover:border-emerald-500 text-xs text-slate-700 dark:text-slate-200 transition-colors shadow-2xs"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((t) => {
              const isUser = t.role === 'user';
              return (
                <div key={t.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm shadow-xs ${
                      isUser
                        ? 'bg-emerald-600 text-white rounded-br-sm'
                        : 'bg-white dark:bg-[#1A242D] text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-800 rounded-bl-sm'
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words leading-relaxed">{t.text}</p>
                    {!isUser && (
                      <div className="mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(t.text);
                            setCopiedId(t.id);
                            setTimeout(() => setCopiedId(null), 1500);
                          }}
                          className="inline-flex items-center gap-1 hover:text-emerald-600"
                        >
                          {copiedId === t.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          {copiedId === t.id ? 'Disalin' : 'Salin'}
                        </button>
                        {onSaveToNotes && (
                          <button
                            type="button"
                            onClick={() => onSaveToNotes(t.text)}
                            className="inline-flex items-center gap-1 hover:text-emerald-600"
                          >
                            <Bookmark className="w-3 h-3" />
                            Simpan ke Catatan
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          {loading && (
            <div className="flex justify-start">
              <div className="rounded-2xl rounded-bl-sm px-4 py-2.5 bg-white dark:bg-[#1A242D] border border-slate-200 dark:border-slate-800 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                PK AI sedang berpikir...
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendPrompt(input);
          }}
          className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111820] flex items-center gap-2 shrink-0"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Tanya PK AI apa saja..."
            className="flex-1 min-w-0 px-4 py-2.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="min-w-[44px] min-h-[44px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center justify-center transition-colors shrink-0"
            aria-label="Kirim ke PK AI"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
