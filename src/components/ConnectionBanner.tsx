import { Lock, RefreshCw, WifiOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useNezhaWS } from "@/lib/ws";

/** WebSocket 断开时的顶部细条提示(连接成功过才提示,冷启动不闪) */
export function ConnectionBanner() {
  const { connected } = useNezhaWS();
  const { t } = useI18n();
  const wasConnected = useRef(false);
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (connected) {
      wasConnected.current = true;
      setShow(false);
      return;
    }
    if (!wasConnected.current) return;
    // 短暂抖动不提示,持续 3s 断开才显示
    const timer = setTimeout(() => setShow(true), 3000);
    return () => clearTimeout(timer);
  }, [connected]);

  if (!show) return null;

  return (
    <div className="border-b border-warn/20 bg-warn/10">
      <div className="mx-auto flex h-8 max-w-screen-xl items-center gap-2 px-4 sm:px-6">
        <span className="size-1.5 rounded-full bg-warn animate-pulse-soft" />
        <span className="text-xs text-warn">
          {t("disconnected")} · {t("connecting")}…
        </span>
      </div>
    </div>
  );
}

/** 冷启动建连失败或开启强制认证时的占位卡片,替代无限骨架屏 */
export function ConnectionFallback({ className }: { className?: string }) {
  const { status, reconnect } = useNezhaWS();
  const { t } = useI18n();

  if (status !== "auth_required" && status !== "failed") return null;

  const isAuth = status === "auth_required";

  return (
    <div
      className={cn(
        "card flex flex-col items-center justify-center gap-4 px-6 py-20 text-center",
        className,
      )}
    >
      <span className="flex size-11 items-center justify-center rounded-xl border border-line bg-surface-inset text-muted">
        {isAuth ? <Lock size={18} strokeWidth={1.8} /> : <WifiOff size={18} strokeWidth={1.8} />}
      </span>
      <div className="flex flex-col items-center gap-1">
        <p className="text-sm font-medium text-fg">
          {isAuth ? t("authRequired") : t("connectFailed")}
        </p>
        <p className="max-w-sm text-xs text-faint">
          {isAuth ? t("authRequiredDesc") : t("connectFailedDesc")}
        </p>
      </div>
      {isAuth ? (
        <a
          href="/dashboard"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/35 bg-accent/10 px-3.5 text-xs font-medium text-accent transition-colors hover:bg-accent/15"
        >
          {t("goLogin")}
        </a>
      ) : (
        <button
          type="button"
          onClick={reconnect}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-inset px-3.5 text-xs font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
        >
          <RefreshCw size={12} strokeWidth={2} />
          {t("retry")}
        </button>
      )}
    </div>
  );
}
