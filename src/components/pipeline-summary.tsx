"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChartNoAxesCombined, ChevronDown, Download } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { buildPipelineFlow, layoutPipelineFlow, type FlowFrame, type FlowNode, type PipelineTransition } from "@/lib/pipeline-summary";
import "./pipeline-summary.css";

type SummaryStatus = { slug: string; label: string; color: string };
type SummaryProps = {
  locale: Locale;
  rows: { applicationId: string; status: string }[];
  statuses: SummaryStatus[];
  events: PipelineTransition[];
};
const colors: Record<string, string> = { gray: "#8290a4", blue: "#1455f3", amber: "#ad7c24", purple: "#8176b5", green: "#287e61", red: "#c25e68" };

const shortNames = new Map([["Interview pending", "Int. due"], ["Interviewed", "Int. held"]]);

function shortLabel(label: string, budget: number, fontSize: number) {
  if (fontSize === 10 && budget >= 34 && (label === "Int. due" || label === "Int. held")) return label;
  // Reserve space for an ellipsis without splitting UTF-16 surrogate pairs.
  let width = 0;
  let clipped = "";
  for (const char of label) {
    width += (/[^\x00-\x7F]|[MWmw@%&]/.test(char) ? 1 : /[ilI .,'!]/.test(char) ? .31 : .62) * fontSize;
    if (width > budget) return clipped ? `${clipped}…` : "";
    if (width + fontSize <= budget) clipped += char;
  }
  return label;
}

export function PipelineSummary({ locale, rows, statuses, events }: SummaryProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  return <section className="pipeline-summary" aria-labelledby={`${id}-heading`}>
    <div className="pipeline-summary-header">
      <div><h2 id={`${id}-heading`}>{text("申请全景", "Application overview")}</h2><p>{text(`共 ${rows.length} 条记录`, `${rows.length} ${rows.length === 1 ? "record" : "records"}`)}</p></div>
      <button className="button button-secondary" type="button" aria-expanded={open} aria-controls={`${id}-chart`} onClick={() => setOpen((value) => !value)}><ChartNoAxesCombined size={17} />{open ? text("收起流向图", "Hide flow") : text("查看流向图", "View flow")}<ChevronDown size={15} className={open ? "flow-chevron-open" : ""} /></button>
    </div>
    <div id={`${id}-chart`} hidden={!open}>
      {open ? <PipelineFlowChart locale={locale} rows={rows} statuses={statuses} events={events} /> : null}
    </div>
  </section>;
}

function chartViewport() {
  const nav = document.querySelector(".workspace-nav");
  const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  const bottom = nav && getComputedStyle(nav).position === "fixed" ? nav.getBoundingClientRect().top : window.innerHeight;
  return { top, bottom };
}

function useChartFrame(hasRecords: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<FlowFrame>();
  const revealed = useRef(false);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const summary = element.closest(".pipeline-summary");
    const legend = summary?.querySelector(".pipeline-flow-legend");
    revealed.current = false;
    const measure = () => {
      const width = element.clientWidth;
      const { top, bottom } = chartViewport();
      const header = summary ? element.getBoundingClientRect().top - summary.getBoundingClientRect().top : 0;
      const available = bottom - top - header - (legend?.clientHeight ?? 0) - 4;
      const height = Math.max(138, Math.min(360, Math.round(window.innerHeight * .42), Math.floor(available)));
      if (width) setFrame((old) => old?.width === width && old.height === height ? old : { width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (legend) observer.observe(legend);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [hasRecords]);
  // Wait until the measured SVG is in the DOM. Otherwise a phone can measure
  // the desktop-sized placeholder and leave the real diagram under the tabs.
  useLayoutEffect(() => {
    const summary = container.current?.closest(".pipeline-summary");
    const legend = summary?.querySelector(".pipeline-flow-legend");
    if (!frame || revealed.current || !summary || !legend) return;
    revealed.current = true;
    const { top, bottom } = chartViewport();
    if (legend.getBoundingClientRect().bottom > bottom || summary.getBoundingClientRect().top < top) {
      summary.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [frame]);
  return { container, frame };
}

export function PipelineFlowChart({ locale, rows, statuses, events }: SummaryProps) {
  const id = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const [exportError, setExportError] = useState(false);
  const { container, frame } = useChartFrame(rows.length > 0);
  const [exporting, setExporting] = useState(false);
  const flow = useMemo(() => buildPipelineFlow(rows, events), [rows, events]);
  const order = useMemo(() => statuses.map((status) => status.slug), [statuses]);
  const layout = useMemo(() => layoutPipelineFlow(flow, order, exporting ? undefined : frame ?? { width: 960, height: 320 }), [flow, order, exporting, frame]);
  const statusMap = new Map(statuses.map((status) => [status.slug, status]));
  const text = (zh: string, en: string) => locale === "zh" ? zh : en;
  const label = (node: FlowNode) => node.kind === "total" ? text("全部条目", "All records")
    : node.kind === "gap" ? text("记录缺口", "History gap")
    : node.kind === "collapsed" ? text("中间阶段已折叠", "Earlier stages folded")
    : statusMap.get(node.status)?.label ?? text("未识别状态", "Unknown status");
  const color = (node: FlowNode) => node.kind === "total" ? "#101116" : colors[statusMap.get(node.status)?.color ?? "gray"] ?? colors.gray;
  const currentByStatus = new Map<string, FlowNode>();
  for (const node of layout.nodes.filter((item) => item.currentCount > 0)) {
    const existing = currentByStatus.get(node.status);
    currentByStatus.set(node.status, existing ? { ...existing, value: existing.value + node.currentCount } : { ...node, value: node.currentCount });
  }
  const current = [...currentByStatus.values()];
  const download = () => {
    if (!svgRef.current) return;
    setExportError(false);
    try {
      // Export the unconstrained diagram with all labels, even on phones.
      flushSync(() => setExporting(true));
      const svg = svgRef.current.cloneNode(true) as SVGSVGElement;
      svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `jobpilot-application-flow-${new Date().toISOString().slice(0, 10)}.svg`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setExportError(true); }
    finally { flushSync(() => setExporting(false)); }
  };

  if (!flow.total) return <div className="pipeline-summary-empty"><ChartNoAxesCombined size={28} aria-hidden="true" /><p>{text("添加第一条申请后，这里就会出现流向图。", "Add your first application to start your flow chart.")}</p><span>{text("后续阶段变化会自动纳入，无需手动生成。", "Future status changes will be included automatically.")}</span></div>;

  return <div className="pipeline-flow-content">
    <div className="pipeline-flow-caption"><p>{layout.labels.size < layout.nodes.length || [...layout.labels.values()].includes("count")
      ? text("分支较多，完整标注见 SVG。", "Download the SVG for all branch labels.")
      : text("每个阶段标注到达数和停留数。", "Reached vs. still here")}</p><button className="button button-quiet compact-button" type="button" onClick={download}><Download size={15} />{text("下载 SVG", "Download SVG")}</button></div>
    <div className="pipeline-flow-diagram" ref={container}>
      <svg ref={svgRef} role="img" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} viewBox={`0 0 ${layout.width} ${layout.height}`} width={layout.width} height={layout.height} fontFamily="Helvetica Neue, Arial, PingFang SC, Microsoft YaHei, sans-serif">
        <title id={`${id}-title`}>{text("申请阶段流向图", "Application stage flow")}</title>
        <desc id={`${id}-description`}>{text("依据已记录的阶段汇总申请进展，状态回改已合并。", "Progress is summarized from recorded stages, with reverted statuses merged.")}</desc>
        <rect width={layout.width} height={layout.height} fill="#ffffff" />
        {layout.links.map((link) => <path key={link.target} d={link.path} fill={color(link.targetNode)} fillOpacity={0.24}><title>{`${label(link.sourceNode)} → ${label(link.targetNode)} · ${link.value}`}</title></path>)}
        {layout.nodes.map((node) => {
          const terminal = node.currentCount === node.value;
          const stopped = node.currentCount > 0 && !terminal;
          const detail = layout.labels.get(node.id);
          const x = node.x + (terminal ? layout.barWidth + 6 : 0);
          const y = terminal ? node.y + node.height / 2 : node.y;
          const budget = (terminal ? layout.lastColumn - layout.barWidth - 6 : layout.departure) - 2;
          const fontSize = layout.compact ? locale === "en" && budget < 56 ? 10 : 11 : 13;
          const still = text(`${node.currentCount} 条停留`, `${node.currentCount} still here`);
          const compactStill = text(`停留${node.currentCount}`, `${node.currentCount} here`);
          const separate = stopped && layout.compact;
          const countY = y + (detail === "count" ? terminal ? 5 : -5 : terminal ? -2 : separate ? -39 : -24);
          const fullName = label(node);
          const compactName = node.kind === "total" ? text("全部", "All") : shortNames.get(fullName) ?? fullName;
          const name = layout.compact && budget < 95
            ? shortLabel(compactName, budget, fontSize)
            : shortLabel(fullName, budget, fontSize);
          return <g key={node.id}>
            <title>{`${label(node)} · ${node.value}${stopped ? ` · ${still}` : ""}`}</title>
            <rect x={node.x} y={node.y} width={layout.barWidth} height={node.height} fill={color(node)} />
            {detail && <text x={x} y={countY} fill="#101116" fontSize={layout.compact ? 14 : 17} fontWeight={700}>{node.value}
              {detail === "full" && stopped && <tspan x={separate ? x : undefined} dy={separate ? 15 : undefined} dx={separate ? undefined : 8} fill="#596477" fontSize={11} fontWeight={400}>{separate ? compactStill : still}</tspan>}
            </text>}
            {detail === "full" && name && <text x={x} y={y + (terminal ? 15 : -7)} fill="#363d49" fontSize={fontSize}>{name}</text>}
          </g>;
        })}
      </svg>
    </div>
    <ul className="pipeline-flow-legend" aria-label={text("当前状态统计", "Current status counts")}>{current.map((node) => <li key={node.id}><i aria-hidden="true" style={{ background: color(node) }} /><span>{label(node)}</span><strong>{node.value}</strong><small>{Math.round(node.value / flow.total * 100)}%</small></li>)}</ul>
    <div className="pipeline-flow-notes">
      {layout.nodes.filter((node) => node.currentCount > 0).length > current.length ? <p>{text("不同历史路径分别展示，同名当前状态的合计见上方。", "Different histories are shown separately. Current status totals are listed above.")}</p> : null}
      {flow.simplifiedHistory > 0 ? <p>{text("重复和回改状态已合并，完整记录保留在申请时间线。", "Reverted statuses are combined. Full history remains in each timeline.")}</p> : null}
      {flow.withoutHistory > 0 ? <p>{text(`${flow.withoutHistory} 条暂无阶段变更记录，仅展示当前状态。`, `${flow.withoutHistory} records have no status changes and show only their current status.`)}</p> : null}
      {flow.incompleteHistory > 0 ? <p>{text(`${flow.incompleteHistory} 条存在记录缺口，不推测缺失阶段。`, `${flow.incompleteHistory} records have history gaps. Missing stages are not inferred.`)}</p> : null}
      {flow.collapsedHistory > 0 ? <p>{text(`${flow.collapsedHistory} 条较长路径已折叠中间记录，保留最早和最近的阶段。`, `${flow.collapsedHistory} longer paths have folded middle visits, keeping the earliest and most recent stages.`)}</p> : null}
    </div>
    {exportError ? <p className="form-error" role="alert">{text("下载失败，请重试。", "Download failed. Please try again.")}</p> : null}
  </div>;
}
