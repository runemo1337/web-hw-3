import { useEffect, useId, useMemo, useRef, useState } from "react"
import { fetchCoinMarketChart } from "../services/coingecko"
import {
  formatChartTime,
  formatPercent,
  formatPrice
} from "../utils/format"

const PERIODS = [
  { id: "1", label: "24Ч" },
  { id: "7", label: "7Д" },
  { id: "30", label: "30Д" },
  { id: "90", label: "90Д" },
  { id: "365", label: "1Г" }
]

const SVG_WIDTH = 720
const SVG_HEIGHT = 240
const PAD_X = 8
const PAD_Y = 20

function buildSparklinePoints(sparklinePrices) {
  if (!Array.isArray(sparklinePrices) || sparklinePrices.length < 2) return []
  const now = Date.now()
  const totalMs = 7 * 24 * 60 * 60 * 1000
  const stepMs = totalMs / (sparklinePrices.length - 1)
  return sparklinePrices.map((price, idx) => [
    now - totalMs + idx * stepMs,
    price
  ])
}

export default function PriceChart({ coin }) {
  const [period, setPeriod] = useState("7")
  const [chartState, setChartState] = useState({
    status: "ready",
    points: [],
    error: null
  })
  const [hoverIndex, setHoverIndex] = useState(null)
  const [selection, setSelection] = useState(null)
  const [reloadTick, setReloadTick] = useState(0)
  const svgRef = useRef(null)
  const isDraggingRef = useRef(false)
  const gradientId = useId()
  const rangeGradientId = useId()
  const clipId = useId()

  const sparklinePoints = useMemo(
    () => buildSparklinePoints(coin.sparkline_in_7d?.price),
    [coin.sparkline_in_7d]
  )

  useEffect(() => {
    setPeriod("7")
    setHoverIndex(null)
    setSelection(null)
    isDraggingRef.current = false
  }, [coin.id])

  useEffect(() => {
    setHoverIndex(null)
    setSelection(null)
    isDraggingRef.current = false

    if (period === "7" && sparklinePoints.length >= 2) {
      setChartState({ status: "ready", points: sparklinePoints, error: null })
      return
    }

    const controller = new AbortController()
    setChartState((prev) => ({
      status: "loading",
      points: prev.points,
      error: null
    }))

    fetchCoinMarketChart(coin.id, period, controller.signal)
      .then((points) => {
        if (!controller.signal.aborted) {
          setChartState({ status: "ready", points, error: null })
        }
      })
      .catch((err) => {
        if (err?.name === "AbortError" || controller.signal.aborted) return
        setChartState({
          status: "error",
          points: sparklinePoints,
          error: err?.message || "Не удалось загрузить данные графика."
        })
      })

    return () => controller.abort()
  }, [coin.id, period, sparklinePoints, reloadTick])

  const points = chartState.points

  const chartGeometry = useMemo(() => {
    if (!points || points.length < 2) return null

    const prices = points.map((p) => p[1])
    const min = Math.min(...prices)
    const max = Math.max(...prices)
    const range = max - min || 1

    const coords = points.map(([ts, price], idx) => {
      const x =
        PAD_X + (idx / (points.length - 1)) * (SVG_WIDTH - PAD_X * 2)
      const y =
        SVG_HEIGHT -
        PAD_Y -
        ((price - min) / range) * (SVG_HEIGHT - PAD_Y * 2)
      return { x, y, ts, price }
    })

    const linePath = coords
      .map(
        (pt, idx) =>
          `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`
      )
      .join(" ")

    const first = coords[0]
    const last = coords[coords.length - 1]
    const areaPath = `${linePath} L${last.x.toFixed(1)},${SVG_HEIGHT} L${first.x.toFixed(
      1
    )},${SVG_HEIGHT} Z`

    const deltaPct = first.price
      ? ((last.price - first.price) / first.price) * 100
      : 0

    return {
      coords,
      linePath,
      areaPath,
      min,
      max,
      deltaPct,
      isPositive: deltaPct >= 0
    }
  }, [points])

  function getIndexFromClientX(clientX) {
    if (!svgRef.current || !chartGeometry) return null
    const rect = svgRef.current.getBoundingClientRect()
    if (!rect.width) return null
    const relX = (clientX - rect.left) / rect.width
    const clamped = Math.max(0, Math.min(1, relX))
    return Math.round(clamped * (chartGeometry.coords.length - 1))
  }

  function handlePointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return
    const idx = getIndexFromClientX(event.clientX)
    if (idx === null) return
    isDraggingRef.current = true
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setHoverIndex(null)
    setSelection({ startIdx: idx, endIdx: idx })
  }

  function handlePointerMove(event) {
    const idx = getIndexFromClientX(event.clientX)
    if (idx === null) return
    if (isDraggingRef.current) {
      setSelection((prev) => (prev ? { ...prev, endIdx: idx } : null))
    } else if (!selection) {
      setHoverIndex(idx)
    }
  }

  function handlePointerEnd(event) {
    if (!isDraggingRef.current) return
    isDraggingRef.current = false
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setSelection((prev) =>
      prev && prev.startIdx !== prev.endIdx ? prev : null
    )
  }

  function handlePointerLeave() {
    if (!isDraggingRef.current) {
      setHoverIndex(null)
    }
  }

  const selectedRange = useMemo(() => {
    if (!selection || !chartGeometry || selection.startIdx === selection.endIdx) {
      return null
    }
    const lo = Math.min(selection.startIdx, selection.endIdx)
    const hi = Math.max(selection.startIdx, selection.endIdx)
    const start = chartGeometry.coords[lo]
    const end = chartGeometry.coords[hi]
    if (!start || !end) return null
    const deltaUsd = end.price - start.price
    const deltaPct = start.price !== 0 ? (deltaUsd / start.price) * 100 : 0
    const isPositive = deltaUsd >= 0
    let minY = SVG_HEIGHT
    for (let i = lo; i <= hi; i++) {
      if (chartGeometry.coords[i].y < minY) minY = chartGeometry.coords[i].y
    }
    return {
      start,
      end,
      deltaUsd,
      deltaPct,
      isPositive,
      badgeAtBottom: minY < 75,
      color: isPositive ? "var(--positive)" : "var(--negative)"
    }
  }, [selection, chartGeometry])

  const activePoint =
    !selection && hoverIndex !== null && chartGeometry
      ? chartGeometry.coords[hoverIndex]
      : null

  const strokeColor = chartGeometry?.isPositive
    ? "var(--positive)"
    : "var(--negative)"

  const tooltipLeftPct = activePoint
    ? Math.max(12, Math.min(88, (activePoint.x / SVG_WIDTH) * 100))
    : 50

  const rangeBadgeLeftPct = selectedRange
    ? Math.max(
        20,
        Math.min(
          80,
          (((selectedRange.start.x + selectedRange.end.x) / 2) / SVG_WIDTH) * 100
        )
      )
    : 50

  const signedRangeDeltaUsd = selectedRange
    ? `${selectedRange.deltaUsd > 0 ? "+" : ""}${formatPrice(selectedRange.deltaUsd)}`
    : ""

  return (
    <div className="chart-section glass-subpanel">
      <div className="chart-header">
        <div className="chart-price-readout">
          {selectedRange ? (
            <>
              <div className="chart-active-price chart-range-prices mono">
                {formatPrice(selectedRange.start.price)} →{" "}
                {formatPrice(selectedRange.end.price)}
              </div>
              <div className="chart-active-meta">
                <span
                  className={`change-pill mono ${
                    selectedRange.isPositive ? "positive" : "negative"
                  }`}
                >
                  {selectedRange.isPositive ? "▲" : "▼"}{" "}
                  {formatPercent(selectedRange.deltaPct)} ({signedRangeDeltaUsd})
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="chart-active-price mono">
                {formatPrice(
                  activePoint ? activePoint.price : coin.current_price
                )}
              </div>
              <div className="chart-active-meta">
                {activePoint ? (
                  <span className="chart-hover-date mono">
                    {formatChartTime(activePoint.ts, period)}
                  </span>
                ) : (
                  chartGeometry && (
                    <span
                      className={`change-pill mono ${
                        chartGeometry.isPositive ? "positive" : "negative"
                      }`}
                    >
                      {chartGeometry.isPositive ? "▲" : "▼"}{" "}
                      {formatPercent(chartGeometry.deltaPct)} за{" "}
                      {PERIODS.find((p) => p.id === period)?.label}
                    </span>
                  )
                )}
              </div>
            </>
          )}
        </div>

        <div className="chart-periods" role="tablist" aria-label="Период графика">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={period === p.id}
              className={`period-btn mono${period === p.id ? " active" : ""}`}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="chart-canvas-wrap">
        {chartState.status === "loading" && (
          <div className="chart-overlay" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>Загрузка графика…</span>
          </div>
        )}

        {chartState.status === "error" && (
          <div className="chart-error-banner" role="alert">
            <span>{chartState.error}</span>
            <div className="chart-error-actions">
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => setReloadTick((t) => t + 1)}
              >
                Повторить
              </button>
              {period !== "7" && sparklinePoints.length >= 2 && (
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => setPeriod("7")}
                >
                  Показать 7Д
                </button>
              )}
            </div>
          </div>
        )}

        {chartGeometry ? (
          <>
            <div className="chart-svg-box">
              {selectedRange && (
                <div
                  className={`chart-range-badge ${
                    selectedRange.isPositive ? "positive" : "negative"
                  }${selectedRange.badgeAtBottom ? " chart-range-badge--bottom" : ""}`}
                  style={{ left: `${rangeBadgeLeftPct}%` }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                <div className="chart-range-badge-top">
                  <span
                    className={`chart-range-badge-delta mono ${
                      selectedRange.isPositive ? "text-positive" : "text-negative"
                    }`}
                  >
                    {selectedRange.isPositive ? "▲" : "▼"}{" "}
                    {formatPercent(selectedRange.deltaPct)} ({signedRangeDeltaUsd})
                  </span>
                  <button
                    type="button"
                    className="chart-range-clear"
                    onClick={() => setSelection(null)}
                    aria-label="Сбросить выделение"
                    title="Сбросить выделение"
                  >
                    ✕
                  </button>
                </div>
                <div className="chart-range-badge-dates mono">
                  {formatChartTime(selectedRange.start.ts, period)} —{" "}
                  {formatChartTime(selectedRange.end.ts, period)}
                </div>
              </div>
            )}

            {activePoint && (
              <div
                className="chart-tooltip"
                style={{ left: `${tooltipLeftPct}%` }}
              >
                <div className="chart-tooltip-price mono">
                  {formatPrice(activePoint.price)}
                </div>
                <div className="chart-tooltip-time mono">
                  {formatChartTime(activePoint.ts, period)}
                </div>
              </div>
            )}

            <svg
              ref={svgRef}
              className="price-chart-svg"
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`График цены ${coin.name}`}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
              onPointerLeave={handlePointerLeave}
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={strokeColor} stopOpacity="0.34" />
                  <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
                </linearGradient>
                {selectedRange && (
                  <>
                    <linearGradient id={rangeGradientId} x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor={selectedRange.color}
                        stopOpacity="0.36"
                      />
                      <stop
                        offset="100%"
                        stopColor={selectedRange.color}
                        stopOpacity="0.02"
                      />
                    </linearGradient>
                    <clipPath id={clipId}>
                      <rect
                        x={selectedRange.start.x}
                        y={0}
                        width={Math.max(
                          1,
                          selectedRange.end.x - selectedRange.start.x
                        )}
                        height={SVG_HEIGHT}
                      />
                    </clipPath>
                  </>
                )}
              </defs>

              <line
                x1={PAD_X}
                y1={PAD_Y}
                x2={SVG_WIDTH - PAD_X}
                y2={PAD_Y}
                className="chart-grid-line"
              />
              <line
                x1={PAD_X}
                y1={SVG_HEIGHT / 2}
                x2={SVG_WIDTH - PAD_X}
                y2={SVG_HEIGHT / 2}
                className="chart-grid-line"
              />
              <line
                x1={PAD_X}
                y1={SVG_HEIGHT - PAD_Y}
                x2={SVG_WIDTH - PAD_X}
                y2={SVG_HEIGHT - PAD_Y}
                className="chart-grid-line"
              />

              <g className={selectedRange ? "chart-series-dimmed" : undefined}>
                <path d={chartGeometry.areaPath} fill={`url(#${gradientId})`} />
                <path
                  d={chartGeometry.linePath}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>

              {selectedRange && (
                <>
                  <rect
                    x={selectedRange.start.x}
                    y={PAD_Y / 2}
                    width={Math.max(1, selectedRange.end.x - selectedRange.start.x)}
                    height={SVG_HEIGHT - PAD_Y}
                    fill={selectedRange.color}
                    fillOpacity="0.09"
                  />
                  <g clipPath={`url(#${clipId})`}>
                    <path
                      d={chartGeometry.areaPath}
                      fill={`url(#${rangeGradientId})`}
                    />
                    <path
                      d={chartGeometry.linePath}
                      fill="none"
                      stroke={selectedRange.color}
                      strokeWidth="2.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                  <line
                    x1={selectedRange.start.x}
                    y1={selectedRange.start.y}
                    x2={selectedRange.end.x}
                    y2={selectedRange.start.y}
                    stroke={selectedRange.color}
                    strokeWidth="1.2"
                    strokeDasharray="3 3"
                    strokeOpacity="0.58"
                  />
                  {[selectedRange.start, selectedRange.end].map((pt, i) => (
                    <g key={i}>
                      <line
                        x1={pt.x}
                        y1={PAD_Y / 2}
                        x2={pt.x}
                        y2={SVG_HEIGHT - PAD_Y / 2}
                        stroke={selectedRange.color}
                        strokeWidth="1.4"
                        strokeDasharray="4 3"
                        strokeOpacity="0.85"
                      />
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r="8.5"
                        fill={selectedRange.color}
                        fillOpacity="0.24"
                      />
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r="4.5"
                        fill={selectedRange.color}
                        stroke="var(--bg-base)"
                        strokeWidth="2"
                      />
                    </g>
                  ))}
                </>
              )}

              {activePoint && (
                <>
                  <line
                    x1={activePoint.x}
                    y1={PAD_Y / 2}
                    x2={activePoint.x}
                    y2={SVG_HEIGHT - PAD_Y / 2}
                    stroke="var(--chart-crosshair)"
                    strokeWidth="1.2"
                    strokeDasharray="4 4"
                  />
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.y}
                    r="8"
                    fill={strokeColor}
                    fillOpacity="0.25"
                  />
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.y}
                    r="4.2"
                    fill={strokeColor}
                    stroke="var(--bg-base)"
                    strokeWidth="2"
                  />
                </>
              )}
            </svg>
            </div>

            <div className="chart-bounds mono">
              <span>Мин: {formatPrice(chartGeometry.min)}</span>
              <span className="chart-hint">
                {selectedRange
                  ? "Кликните для сброса"
                  : "Потяните по графику для замера"}
              </span>
              <span>Макс: {formatPrice(chartGeometry.max)}</span>
            </div>
          </>
        ) : (
          <div className="chart-empty">Нет данных для построения графика</div>
        )}
      </div>
    </div>
  )
}
