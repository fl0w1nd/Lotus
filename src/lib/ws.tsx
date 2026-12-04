import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { NezhaServer, ServerHost, ServerState, WSResponse } from "@/types/nezha";

/**
 * 后端所有字段都带 json omitempty——零值字段会从 JSON 中整个消失
 * (如 load_1 为 0 时不存在 load_1 键)。在唯一数据入口归一化,
 * 下游组件可以放心使用 .toFixed() / .join() 等。
 */
const HOST_DEFAULTS: ServerHost = {
  platform: "",
  platform_version: "",
  cpu: [],
  gpu: [],
  mem_total: 0,
  disk_total: 0,
  swap_total: 0,
  arch: "",
  boot_time: 0,
  version: "",
};

const STATE_DEFAULTS: ServerState = {
  cpu: 0,
  mem_used: 0,
  swap_used: 0,
  disk_used: 0,
  net_in_transfer: 0,
  net_out_transfer: 0,
  net_in_speed: 0,
  net_out_speed: 0,
  uptime: 0,
  load_1: 0,
  load_5: 0,
  load_15: 0,
  tcp_conn_count: 0,
  udp_conn_count: 0,
  process_count: 0,
  temperatures: [],
  gpu: [],
  gpus: [],
};

/**
 * 后端仅在 WebSocket 第一帧下发 public_note(后续帧恒为空,见
 * nezha getServerStat(count == 0, ...)),缓存首帧值供后续帧回退,
 * 否则账单/套餐信息在连接 2 秒后就会消失。
 */
const noteCache = new Map<number, string>();

function normalizeServer(s: Partial<NezhaServer>): NezhaServer {
  const id = s.id ?? 0;
  if (s.public_note) {
    noteCache.set(id, s.public_note);
  }
  return {
    id,
    name: s.name ?? "",
    public_note: s.public_note || noteCache.get(id) || "",
    last_active: s.last_active ?? "",
    country_code: s.country_code ?? "",
    host: { ...HOST_DEFAULTS, ...s.host },
    state: { ...STATE_DEFAULTS, ...s.state },
  };
}

export interface HistoryPoint {
  t: number;
  cpu: number;
  memPct: number;
  up: number;
  down: number;
}

const HISTORY_CAP = 90;

export type WSStatus = "connecting" | "connected" | "auth_required" | "failed";

/**
 * 探测面板是否开启强制认证 (ForceAuth):
 * /api/v1/server-group 与 /ws/server 同属 optionalAuth 路由组,
 * 游客正常返回 200; 开启 ForceAuth 后哪吒返回 HTTP 200 + { success: false, error: "ApiErrorUnauthorized" }
 * (部分反代/mock 返回 HTTP 401)。
 */
async function probeAuthRequired(): Promise<boolean> {
  try {
    const res = await fetch("/api/v1/server-group");
    if (res.status === 401) return true;
    const body = (await res.json()) as { success?: boolean; error?: string };
    return body.success === false && /unauthorized/i.test(body.error ?? "");
  } catch {
    return false;
  }
}

interface WSContextValue {
  snapshot: WSResponse | null;
  connected: boolean;
  status: WSStatus;
  reconnect: () => void;
  /** 每台服务器最近的实时采样,用于卡片迷你图 */
  historyOf: (serverId: number) => HistoryPoint[];
}

const WSContext = createContext<WSContextValue>({
  snapshot: null,
  connected: false,
  status: "connecting",
  reconnect: () => {},
  historyOf: () => [],
});

export function useNezhaWS() {
  return useContext(WSContext);
}

export function WSProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<WSResponse | null>(null);
  const [status, setStatus] = useState<WSStatus>("connecting");
  const ws = useRef<WebSocket | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  const hasSnapshot = useRef(false);
  const authRequired = useRef(false);
  const attemptId = useRef(0);
  const connectRef = useRef<(() => void) | null>(null);
  const history = useRef(new Map<number, HistoryPoint[]>());

  const historyOf = useCallback((serverId: number) => history.current.get(serverId) ?? [], []);

  const reconnect = useCallback(() => {
    if (
      ws.current &&
      (ws.current.readyState === WebSocket.OPEN || ws.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    retries.current = 0;
    authRequired.current = false;
    setStatus("connecting");
    connectRef.current?.();
  }, []);

  useEffect(() => {
    let disposed = false;

    const scheduleRetry = () => {
      if (disposed || retries.current >= 60) return;
      retries.current += 1;
      retryTimer.current = setTimeout(connect, 3000);
    };

    const connect = () => {
      if (disposed) return;
      const currentAttempt = ++attemptId.current;
      const url = new URL("/api/v1/ws/server", window.location.origin);
      url.protocol = url.protocol.replace("http", "ws");
      const socket = new WebSocket(url);
      ws.current = socket;

      socket.onopen = () => {
        retries.current = 0;
        authRequired.current = false;
        setStatus("connected");
      };

      socket.onmessage = (event) => {
        try {
          const raw = JSON.parse(event.data) as WSResponse;
          const data: WSResponse = {
            now: raw.now ?? Date.now(),
            servers: (raw.servers ?? []).map(normalizeServer),
          };
          for (const s of data.servers) {
            const arr = history.current.get(s.id) ?? [];
            arr.push({
              t: data.now,
              cpu: s.state.cpu,
              memPct: s.host.mem_total ? (s.state.mem_used / s.host.mem_total) * 100 : 0,
              up: s.state.net_out_speed,
              down: s.state.net_in_speed,
            });
            if (arr.length > HISTORY_CAP) arr.splice(0, arr.length - HISTORY_CAP);
            history.current.set(s.id, arr);
          }
          hasSnapshot.current = true;
          setSnapshot(data);
        } catch (err) {
          console.warn("[lotus] failed to parse ws message:", err);
        }
      };

      socket.onclose = () => {
        ws.current = null;
        if (disposed) return;

        // 已有快照时的运行中重连: 保持静默重试, 由 ConnectionBanner 提示
        if (hasSnapshot.current) {
          setStatus(retries.current >= 60 ? "failed" : "connecting");
          scheduleRetry();
          return;
        }

        // 冷启动首次建连失败: 探测是否为 ForceAuth, 避免无限卡在骨架屏
        void probeAuthRequired().then((needAuth) => {
          if (disposed || attemptId.current !== currentAttempt) return;
          if (needAuth) {
            authRequired.current = true;
            setStatus("auth_required");
            return;
          }
          // 连续失败 2 次 (~3s) 展示失败状态, 同时继续后台重试
          if (retries.current >= 1) setStatus("failed");
          scheduleRetry();
        });
      };

      socket.onerror = () => socket.close();
    };

    connectRef.current = connect;
    connect();

    // 用户在管理后台登录切回页面后自动重连
    const onWake = () => {
      if (document.visibilityState === "hidden") return;
      if (authRequired.current || (!ws.current && retries.current >= 60)) {
        reconnect();
      }
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);

    return () => {
      disposed = true;
      connectRef.current = null;
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      ws.current?.close();
    };
  }, [reconnect]);

  return (
    <WSContext.Provider
      value={{ snapshot, connected: status === "connected", status, reconnect, historyOf }}
    >
      {children}
    </WSContext.Provider>
  );
}
