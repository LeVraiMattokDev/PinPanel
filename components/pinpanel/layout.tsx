"use client";

import type { RefObject } from "react";
import { Activity, Boxes, ChevronRight, CircleGauge, DatabaseBackup, LayoutDashboard, Plus, Search, Server, Settings2, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/pinpanel/primitives";
import type { AgentInfo } from "@/lib/api";
import type { AgentState } from "@/lib/store";

export type View = "overview" | "servers" | "templates" | "backups" | "activity";

export const NAV_ITEMS: { id: View; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Vue d’ensemble", icon: LayoutDashboard },
  { id: "servers", label: "Serveurs", icon: Server },
  { id: "templates", label: "Templates", icon: Boxes },
  { id: "backups", label: "Backups", icon: DatabaseBackup },
  { id: "activity", label: "Activité", icon: Activity },
];

function agentLabel(agent: AgentState, info: AgentInfo | null) {
  if (agent === "checking") return "Connexion…";
  if (agent === "unavailable") return "Agent hors ligne";
  return info?.docker.available ? "Docker connecté" : "Docker indisponible";
}

export function Sidebar({
  view,
  onView,
  serverCount,
  agent,
  info,
  onRefresh,
  onSettings,
}: {
  view: View | null;
  onView: (view: View) => void;
  serverCount: number;
  agent: AgentState;
  info: AgentInfo | null;
  onRefresh: () => void;
  onSettings: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <BrandMark />
        <span>PinPanel</span>
        <span className="version">{info?.version ?? ""}</span>
      </div>
      <nav className="main-nav" aria-label="Navigation principale">
        <p className="nav-label">Espace</p>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button key={item.id} className={`nav-item ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={() => onView(item.id)}>
              <Icon />
              <span>{item.label}</span>
              {item.id === "servers" && <b>{serverCount}</b>}
            </button>
          );
        })}
        <p className="nav-label section">Machine</p>
        <button className="nav-item" onClick={onRefresh}>
          <CircleGauge />
          <span>Actualiser</span>
        </button>
        <button className="nav-item" onClick={onSettings}>
          <Settings2 />
          <span>Paramètres</span>
        </button>
      </nav>
      <div className={`host-card ${agent}`}>
        <div className="host-head">
          <span className="host-icon">
            <Server />
          </span>
          <span>
            <b>{info?.host.hostname || "agent local"}</b>
            <small>{info ? `${info.host.platform} ${info.host.release}` : "Docker self-hosted"}</small>
          </span>
        </div>
        <div className="host-row">
          <span>
            <i className="online-dot" />
            {agentLabel(agent, info)}
          </span>
          <b>{info?.docker.version || "—"}</b>
        </div>
      </div>
      <button className="profile" onClick={onSettings}>
        <span>PP</span>
        <span>
          <b>Local</b>
          <small>{info?.authRequired ? "Accès par jeton" : "Accès local"}</small>
        </span>
        <Settings2 />
      </button>
    </aside>
  );
}

export function Topbar({
  title,
  query,
  onQuery,
  onCreate,
  searchRef,
  canCreate,
}: {
  title: string;
  query: string;
  onQuery: (value: string) => void;
  onCreate: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  canCreate: boolean;
}) {
  return (
    <header className="topbar">
      <div className="breadcrumb">
        <span>PinPanel</span>
        <ChevronRight />
        <strong>{title}</strong>
      </div>
      <div className="top-actions">
        <label className="search-box">
          <Search />
          <input ref={searchRef} value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Rechercher un serveur…" aria-label="Rechercher un serveur" />
          <kbd>Ctrl K</kbd>
        </label>
        <Button className="primary-button" onClick={onCreate} disabled={!canCreate} title={canCreate ? undefined : "L’agent doit être connecté"}>
          <Plus />
          Nouveau serveur
        </Button>
      </div>
    </header>
  );
}

export function AgentBanner({ agent, error, updatedAt }: { agent: AgentState; error: string | null; updatedAt: number | null }) {
  if (agent !== "unavailable") return null;
  return (
    <div className="offline-banner" role="status">
      <TriangleAlert />
      <span>
        <b>Agent hors ligne</b>
        {error ? `${error}. ` : ""}
        Lancez <code>npm run panel</code> sur l’hôte, ou vérifiez l’adresse et le jeton dans Paramètres.
        {updatedAt ? ` Dernières données reçues à ${new Date(updatedAt).toLocaleTimeString("fr-FR")}.` : ""}
      </span>
    </div>
  );
}

export function SecurityHint({ info }: { info: AgentInfo | null }) {
  if (!info || info.authRequired) return null;
  return (
    <div className="security-hint">
      <ShieldCheck />
      <span>
        L’agent accepte uniquement les connexions locales. Pour un accès distant, définissez <code>PINPANEL_TOKEN</code> et placez PinPanel derrière un
        reverse proxy TLS.
      </span>
    </div>
  );
}
