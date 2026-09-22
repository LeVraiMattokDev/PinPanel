"use client";

import { ChevronRight, Cpu, DatabaseBackup, HardDrive, MemoryStick, Network, Play, RefreshCw, RotateCcw, Server, Square, TerminalSquare } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { EmptyState, MetricCard, StatusBadge } from "@/components/pinpanel/primitives";
import type { View } from "@/components/pinpanel/layout";
import { formatBytes, type AgentInfo, type ServerAction, type ServerData } from "@/lib/api";
import type { AgentState, MetricHistory } from "@/lib/store";

export function ServerRow({
  server,
  onOpen,
  onAction,
  busy,
}: {
  server: ServerData;
  onOpen: () => void;
  onAction: (action: ServerAction) => void;
  busy: boolean;
}) {
  const running = server.status === "online" || server.status === "starting";
  return (
    <article className="server-row" onClick={onOpen} role="button" tabIndex={0} onKeyDown={(event) => event.key === "Enter" && onOpen()}>
      <span className="server-avatar" style={{ color: server.accent, background: `${server.accent}12`, borderColor: `${server.accent}40` }}>
        {server.icon}
      </span>
      <div className="server-main">
        <div>
          <h3>{server.name}</h3>
          <StatusBadge status={server.status} />
        </div>
        <p>
          {server.template}
          <span>•</span>
          {server.version}
          <span>•</span>:{server.port || "—"}
        </p>
      </div>
      <div className="server-stat">
        <span>CPU</span>
        <b>{server.cpu.toFixed(1)}%</b>
        <Progress value={Math.min(100, server.cpu)} />
      </div>
      <div className="server-stat">
        <span>RAM</span>
        <b>{server.ramUsed}</b>
        <Progress value={Math.min(100, server.ram)} />
      </div>
      <div className="server-uptime">
        <span>Uptime</span>
        <b>{server.uptime}</b>
      </div>
      <div className="row-actions" onClick={(event) => event.stopPropagation()}>
        {running ? (
          <>
            <button aria-label={`Redémarrer ${server.name}`} disabled={busy} onClick={() => onAction("restart")}>
              <RotateCcw />
            </button>
            <button aria-label={`Arrêter ${server.name}`} disabled={busy} onClick={() => onAction("stop")}>
              <Square />
            </button>
          </>
        ) : (
          <button className="play" aria-label={`Démarrer ${server.name}`} disabled={busy} onClick={() => onAction("start")}>
            <Play />
          </button>
        )}
        <button aria-label={`Ouvrir ${server.name}`} onClick={onOpen}>
          <ChevronRight />
        </button>
      </div>
    </article>
  );
}

export function Dashboard({
  servers,
  allServers,
  agent,
  info,
  history,
  query,
  busyId,
  onOpen,
  onAction,
  onNavigate,
}: {
  servers: ServerData[];
  allServers: ServerData[];
  agent: AgentState;
  info: AgentInfo | null;
  history: MetricHistory;
  query: string;
  busyId: number | null;
  onOpen: (id: number) => void;
  onAction: (id: number, action: ServerAction) => void;
  onNavigate: (view: View) => void;
}) {
  const memory = info?.host.memory;
  const disk = info?.host.disk;
  const cpu = history.cpu.at(-1) ?? 0;
  const online = allServers.filter((server) => server.status === "online").length;
  const degraded = allServers.filter((server) => server.status === "error").length;

  return (
    <div className="page-stack">
      <section className="page-heading">
        <div>
          <p className="eyebrow">INFRASTRUCTURE LOCALE</p>
          <h1>Vue d’ensemble</h1>
          <p>
            {info ? `${info.host.hostname} · ${info.host.cpuCount} cœurs` : agent === "checking" ? "Connexion à l’agent…" : "Agent hors ligne"}{" "}
            <span>
              {online} service{online > 1 ? "s" : ""} en ligne{degraded ? ` · ${degraded} en erreur` : ""}.
            </span>
          </p>
        </div>
        <div className="sync-state">
          <RefreshCw />
          <span>
            <b>{info ? "Temps réel" : agent === "checking" ? "Connexion…" : "Hors ligne"}</b>
            <small>actualisation 5 s</small>
          </span>
        </div>
      </section>

      <section className="metrics-grid">
        <MetricCard icon={Cpu} label="Charge CPU" value={`${cpu}%`} note={`${info?.host.cpuCount ?? 0} cœurs · load ${info?.host.load?.[0]?.toFixed(2) ?? "—"}`} progress={cpu} chart={history.cpu} />
        <MetricCard
          icon={MemoryStick}
          label="Mémoire"
          value={memory ? formatBytes(memory.used) : "—"}
          note={memory ? `sur ${formatBytes(memory.total)}` : agent === "checking" ? "mesure en cours" : "agent hors ligne"}
          progress={memory?.percent ?? 0}
          chart={history.memory}
        />
        <MetricCard
          icon={HardDrive}
          label="Stockage"
          value={disk ? formatBytes(disk.used) : "—"}
          note={disk ? `sur ${formatBytes(disk.total)}` : "non mesuré"}
          progress={disk?.percent ?? 0}
          chart={history.disk}
        />
        <MetricCard
          icon={Network}
          label="Conteneurs"
          value={String(allServers.length)}
          note={`${online} actif${online > 1 ? "s" : ""}`}
          progress={allServers.length ? Math.round((online / allServers.length) * 100) : 0}
          chart={history.containers}
        />
      </section>

      <section className="dashboard-grid">
        <div className="panel servers-panel">
          <div className="panel-head">
            <div>
              <h2>Serveurs</h2>
              <span>{servers.length} affiché(s)</span>
            </div>
            <button onClick={() => onNavigate("servers")}>
              Tout voir <ChevronRight />
            </button>
          </div>
          {servers.length ? (
            <div className="server-list">
              {servers.map((server) => (
                <ServerRow
                  key={server.id}
                  server={server}
                  busy={busyId === server.id}
                  onOpen={() => onOpen(server.id)}
                  onAction={(action) => onAction(server.id, action)}
                />
              ))}
            </div>
          ) : (
            <EmptyState icon={Server} title="Aucun serveur">
              {query ? `Aucun résultat pour « ${query} ».` : "Créez votre premier conteneur depuis un template."}
            </EmptyState>
          )}
        </div>

        <aside className="right-column">
          <div className="panel health-panel">
            <div className="panel-head">
              <div>
                <h2>Santé de l’hôte</h2>
                <span>Temps réel</span>
              </div>
              <span className="health-ok">{info?.docker.available ? "Stable" : "Indisponible"}</span>
            </div>
            <div className="health-score">
              <div className="score-ring">
                <span>{info ? Math.max(0, 100 - Math.round((memory?.percent ?? 0) * 0.3) - degraded * 10) : 0}</span>
                <small>/ 100</small>
              </div>
              <div>
                <b>{info?.docker.available ? "Agent et moteur opérationnels" : "Moteur Docker injoignable"}</b>
                <p>
                  Uptime hôte <strong>{info ? `${Math.floor(info.host.uptime / 3600)} h` : "—"}</strong>
                </p>
              </div>
            </div>
            <div className="health-lines">
              <span>
                <i />
                Docker daemon <b>{info?.docker.available ? "Opérationnel" : "Indisponible"}</b>
              </span>
              <span>
                <i />
                Agent PinPanel <b>{info ? "Connecté" : "Hors ligne"}</b>
              </span>
              <span>
                <i />
                Stockage <b>{disk ? `${disk.percent}% utilisé` : "—"}</b>
              </span>
            </div>
          </div>

          <div className="panel quick-panel">
            <div className="panel-head">
              <div>
                <h2>Actions rapides</h2>
                <span>Infrastructure</span>
              </div>
            </div>
            <button onClick={() => onNavigate("backups")}>
              <DatabaseBackup />
              <span>
                <b>Backups</b>
                <small>Volumes persistants</small>
              </span>
              <ChevronRight />
            </button>
            <button onClick={() => onNavigate("templates")}>
              <Server />
              <span>
                <b>Templates</b>
                <small>JSON portable</small>
              </span>
              <ChevronRight />
            </button>
            <button onClick={() => allServers[0] && onOpen(allServers[0].id)} disabled={!allServers.length}>
              <TerminalSquare />
              <span>
                <b>Console</b>
                <small>Commandes conteneur</small>
              </span>
              <ChevronRight />
            </button>
          </div>
        </aside>
      </section>
    </div>
  );
}
