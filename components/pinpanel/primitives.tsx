"use client";

import type { ComponentType, ReactNode } from "react";
import { Progress } from "@/components/ui/progress";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { ServerStatus } from "@/lib/api";

const STATUS_LABELS: Record<ServerStatus, string> = {
  online: "En ligne",
  offline: "Arrêté",
  starting: "Démarrage",
  paused: "En pause",
  error: "En erreur",
};

export function StatusBadge({ status }: { status: ServerStatus }) {
  return (
    <span className={`status-badge ${status}`}>
      <span className="status-dot" />
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function BrandMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

/** Courbe des dernières mesures réelles; reste vide tant qu'il n'y a pas d'historique. */
export function MiniSparkline({ values, color = "#a6ef67" }: { values: number[]; color?: string }) {
  if (values.length < 2) return <svg viewBox="0 0 100 34" className="sparkline" aria-hidden="true" />;
  const points = values
    .map((value, index) => `${(index / (values.length - 1)) * 100},${32 - Math.min(100, Math.max(0, value)) * 0.28}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" className="sparkline" aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function MetricCard({
  icon: Icon,
  label,
  value,
  note,
  progress,
  chart,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: string;
  note: string;
  progress: number;
  chart: number[];
}) {
  const trend = chart.length > 1 ? chart.at(-1)! - chart[0] : 0;
  return (
    <div className="metric-card">
      <div className="metric-top">
        <span className="metric-icon">
          <Icon />
        </span>
        {chart.length > 1 && <span className={`trend ${trend >= 0 ? "up" : "down"}`}>{`${trend >= 0 ? "+" : ""}${trend.toFixed(0)} pt`}</span>}
      </div>
      <div className="metric-value">
        <strong>{value}</strong>
        <span>{note}</span>
      </div>
      <div className="metric-bottom">
        <div>
          <b>{label}</b>
          <Progress value={Math.min(100, Math.max(0, progress))} />
        </div>
        <MiniSparkline values={chart} />
      </div>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, children }: { icon: ComponentType<{ className?: string }>; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon />
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirmer",
  destructive = false,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>{description}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>Annuler</AlertDialogCancel>
          <AlertDialogAction className={destructive ? "confirm-destructive" : undefined} onClick={onConfirm}>
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
