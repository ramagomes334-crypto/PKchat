import React, { useState } from 'react';
import { Download, ShieldCheck, Smartphone, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface PWAInstallButtonProps {
  compact?: boolean;
  menuItem?: boolean;
  onActionDone?: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  menuItem = false,
  onActionDone,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  const handleInstallClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) {
        onActionDone?.();
        return;
      }
    }
    setShowGuide(true);
  };

  return (
    <>
      {menuItem ? (
        <button
          type="button"
          onClick={handleInstallClick}
          className="w-full text-left px-3 py-2 rounded-xl text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/40 flex items-center gap-2"
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          <span>Pasang di HP (Tanpa APK)</span>
        </button>
      ) : compact ? (
        <button
          type="button"
          onClick={handleInstallClick}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 transition-colors"
        >
          {isInstallable ? <Download className="w-3.5 h-3.5 shrink-0" /> : <ShieldCheck className="w-3.5 h-3.5 shrink-0" />}
          <span>Pasang di HP (Tanpa APK &amp; Play Protect)</span>
        </button>
      ) : (
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/60 dark:bg-emerald-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Pasang Langsung di HP (Tanpa APK &amp; Play Protect)</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Terpasang langsung sebagai aplikasi WebAPK resmi lewat browser—tanpa file .apk, tanpa Play Store, dan bebas peringatan Play Protect.
            </p>
          </div>
          <button
            type="button"
            onClick={handleInstallClick}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            {isInstallable ? 'Pasang Sekarang' : 'Cara Pasang di HP'}
          </button>
        </div>
      )}

      {showGuide && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-3xl bg-white dark:bg-[#111820] border border-slate-200 dark:border-slate-800 p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    Pasang PK Chat Tanpa APK
                  </h3>
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    Bebas Google Play Store &amp; Play Protect
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowGuide(false);
                  onActionDone?.();
                }}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Tutup panduan"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 p-3.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Karena memakai teknologi <strong>WebAPK / PWA resmi</strong> langsung dari browser, ponsel Anda tidak perlu mengunduh file <code>.apk</code> atau melewati pemindaian Play Protect.
            </div>

            {isIOS ? (
              <ol className="space-y-2 text-xs text-slate-700 dark:text-slate-300 list-decimal pl-4 leading-relaxed">
                <li>Buka halaman ini menggunakan browser <strong>Safari</strong> di iPhone/iPad.</li>
                <li>Ketuk tombol <strong>Bagikan (Share)</strong> pada bilah bawah Safari.</li>
                <li>Pilih <strong>Tambah ke Layar Utama (Add to Home Screen)</strong>, lalu ketuk <strong>Tambah</strong>.</li>
              </ol>
            ) : (
              <ol className="space-y-2 text-xs text-slate-700 dark:text-slate-300 list-decimal pl-4 leading-relaxed">
                <li>Buka situs PK Chat langsung di browser <strong>Google Chrome</strong> atau <strong>Edge</strong> Android.</li>
                <li>Ketuk ikon menu titik tiga <strong>(&#8942;)</strong> di pojok kanan atas browser.</li>
                <li>Pilih <strong>Instal aplikasi</strong> atau <strong>Tambahkan ke layar utama</strong>, lalu konfirmasi <strong>Instal</strong>.</li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => {
                setShowGuide(false);
                onActionDone?.();
              }}
              className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2.5 text-xs font-semibold text-white transition-colors"
            >
              Mengerti
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 lg:bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Mode Offline — Menampilkan data tersimpan</span>
    </div>
  );
};
