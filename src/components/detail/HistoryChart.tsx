import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Segmented } from "@/components/Segmented";
import { fetchServerMetrics } from "@/lib/api";
import { useIsLogin } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { formatBytes, formatSpeed } from "@/lib/utils";
import type { MetricPeriod, MetricType } from "@/types/nezha";
import { AXIS_PROPS, ChartTooltip, GRID_PROPS, X_AXIS_PROPS } from "./ChartTheme";
import {
  axisWidthFor,
  bytesScale,
  niceScale,
  PERCENT_SCALE,
  speedScale,
  tickFormat,
} from "./chartScale";

const METRICS: {
  key: MetricType;
  labelKey:
    | "cpu"
    | "memory"
    | "disk"
    | "gpu"
    | "netIn"
    | "netOut"
    | "load"
    | "process"
    | "connections";
  unit: "percent" | "bytes" | "speed" | "raw";
  /** 与实时图表保持一致的语义色 */
  color: string;
}[] = [
  { key: "cpu", labelKey: "cpu", unit: "percent", color: "var(--color-c-cpu)" },
  { key: "memory", labelKey: "memory", unit: "bytes", color: "var(--color-c-mem)" },
  { key: "disk", labelKey: "disk", unit: "bytes", color: "var(--color-c-disk)" },
  { key: "gpu", labelKey: "gpu", unit: "percent", color: "var(--lt-accent)" },
  { key: "net_in_speed", labelKey: "netIn", unit: "speed", color: "var(--color-c-in)" },
  { key: "net_out_speed", labelKey: "netOut", unit: "speed", color: "var(--color-c-out)" },
  { key: "load1", labelKey: "load", unit: "raw", color: "var(--lt-accent)" },
  { key: "process_count", labelKey: "process", unit: "raw", color: "var(--color-c-out)" },
  { key: "tcp_conn", labelKey: "connections", unit: "raw", color: "var(--color-c-in)" },
];

export function HistoryChart({
  serverId,
  hasGpu,
  memTotal,
  diskTotal,
}: {
  serverId: number;
  hasGpu?: boolean;
  memTotal?: number;
  diskTotal?: number;
}) {
  const { t } = useI18n();
  const [metric, setMetric] = useState<MetricType>("cpu");
  const [period, setPeriod] = useState<MetricPeriod>("1d");

  // 与后端及官方主题一致: 1d 之外的区间仅登录用户可用, 登出后自动回落
  const isLogin = useIsLogin();
  useEffect(() => {
    if (!isLogin && period !== "1d") setPeriod("1d");
  }, [isLogin, period]);

  const { data, isLoading } = useQuery({
    queryKey: ["metrics", serverId, metric, period],
    queryFn: () => fetchServerMetrics(serverId, metric, period),
    refetchInterval: 5 * 60_000,
  });

  const meta = METRICS.find((m) => m.key === metric) ?? METRICS[0];
  const total = metric === "memory" ? memTotal : metric === "disk" ? diskTotal : undefined;
  // 哪吒 v2 TSDB 的 memory / disk 存储原始已用字节数 (MemUsed / DiskUsed);
  // 已知总量时换算为 0-100% 与实时卡片保持一致, 未知总量时回退为字节刻度
  const displayUnit =
    meta.unit === "bytes" ? (total && total > 0 ? "percent" : "bytes") : meta.unit;

  const points = useMemo(
    () =>
      (data?.data?.data_points ?? []).map((p) => {
        if (meta.unit === "bytes") {
          const v = total && total > 0 ? Math.round((p.value / total) * 1000) / 10 : p.value;
          return { t: p.ts, v };
        }
        return {
          t: p.ts,
          v: meta.unit === "speed" ? p.value : Math.round(p.value * 10) / 10,
        };
      }),
    [data, meta.unit, total],
  );

  // 量纲刻度策略:
  // percent 固定 0-100; speed / bytes 按显示单位取 nice 刻度;
  // raw (负载/进程/连接) 自动基线 — 数据悬浮高位时抬升, 保留波形对比
  const { yDomain, yTicks, yTickFmt, yWidth, scaleUnit } = useMemo(() => {
    if (displayUnit === "percent") {
      return {
        yDomain: PERCENT_SCALE.domain,
        yTicks: PERCENT_SCALE.ticks,
        yTickFmt: (v: number) => String(v),
        yWidth: 26,
        scaleUnit: "",
      };
    }
    if (displayUnit === "speed" || displayUnit === "bytes") {
      const max = points.length ? Math.max(...points.map((p) => p.v)) : 0;
      const sc = displayUnit === "speed" ? speedScale(max) : bytesScale(max);
      return {
        yDomain: sc.domain,
        yTicks: sc.ticks,
        yTickFmt: sc.format,
        yWidth: axisWidthFor(sc.ticks.map(sc.format)),
        scaleUnit: sc.unit,
      };
    }
    const vals = points.map((p) => p.v);
    const sc = niceScale(vals.length ? Math.min(...vals) : 0, vals.length ? Math.max(...vals) : 0, {
      baseline: "auto",
      integer: metric !== "load1",
    });
    const fmt = tickFormat(sc);
    return {
      yDomain: sc.domain,
      yTicks: sc.ticks,
      yTickFmt: fmt,
      yWidth: axisWidthFor(sc.ticks.map(fmt)),
      scaleUnit: "",
    };
  }, [points, displayUnit, metric]);

  const timeLabel = (ts: number) => {
    const d = new Date(ts);
    return period === "1d"
      ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString("en-GB", { month: "2-digit", day: "2-digit" }) +
          " " +
          d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  };

  const fmt = (v: number) =>
    displayUnit === "percent"
      ? `${v}%`
      : displayUnit === "bytes"
        ? formatBytes(v)
        : displayUnit === "speed"
          ? formatSpeed(v)
          : v.toLocaleString();

  const periods: { key: MetricPeriod; label: string }[] = [
    { key: "1d", label: t("period1d") },
    { key: "7d", label: t("period7d") },
    { key: "30d", label: t("period30d") },
  ];

  return (
    <div className="card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold tracking-tight flex items-baseline gap-1">
            <span>{t("history")}</span>
            <span className="text-[10px] font-normal text-faint normal-case">
              {displayUnit === "percent"
                ? "(%)"
                : displayUnit === "speed" || displayUnit === "bytes"
                  ? `(${scaleUnit})`
                  : ""}
            </span>
          </h3>
          <span className="rounded border border-line px-1.5 py-px font-mono text-[10px] uppercase tracking-wider text-faint">
            tsdb
          </span>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Segmented
            label={t("metricSelect")}
            size="sm"
            value={metric}
            onChange={setMetric}
            className="no-scrollbar flex max-w-full overflow-x-auto"
            options={METRICS.filter((m) => m.key !== "gpu" || hasGpu).map((m) => ({
              value: m.key,
              label: (
                <>
                  {metric === m.key && (
                    <span className="size-1.5 rounded-full" style={{ background: m.color }} />
                  )}
                  {t(m.labelKey)}
                </>
              ),
            }))}
          />
          <Segmented
            label={t("timeRange")}
            size="sm"
            value={period}
            onChange={setPeriod}
            itemClassName="font-mono"
            options={periods.map((p) => {
              const locked = !isLogin && p.key !== "1d";
              return {
                value: p.key,
                label: p.label,
                disabled: locked,
                title: locked ? t("loginToView") : undefined,
              };
            })}
          />
        </div>
      </div>

      <ResponsiveContainer width="100%" height={220}>
        <AreaChart
          data={points}
          margin={{
            top: 10,
            right: 0,
            bottom: 0,
            left: 0,
          }}
        >
          <defs>
            <linearGradient id={`g-hist-${metric}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={meta.color} stopOpacity={0.25} />
              <stop offset="100%" stopColor={meta.color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis dataKey="t" tickFormatter={timeLabel} {...X_AXIS_PROPS} minTickGap={70} />
          <YAxis
            tickFormatter={yTickFmt}
            domain={yDomain}
            ticks={yTicks}
            {...AXIS_PROPS}
            width={yWidth}
          />
          <Tooltip
            content={<ChartTooltip formatter={fmt} labelFormatter={(l) => timeLabel(Number(l))} />}
          />
          <Area
            type="monotone"
            dataKey="v"
            name={t(meta.labelKey)}
            stroke={meta.color}
            strokeWidth={1.5}
            fill={`url(#g-hist-${metric})`}
            dot={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>

      {isLoading && <p className="pt-2 text-center font-mono text-[10px] text-faint">…</p>}
    </div>
  );
}
