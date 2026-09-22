"use client";

import { useState } from "react";
import { Archive, Clock3, Code2, Cpu, Folder, HardDrive, MemoryStick, Network, Play, Power, RotateCcw, Save, Square, TerminalSquare, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { AutomationPanel } from "@/components/pinpanel/automation";
import { ConsolePanel } from "@/components/pinpanel/console-panel";
import { FileManager } from "@/components/pinpanel/file-manager";
import { ConfirmDialog, StatusBadge } from "@/components/pinpanel/primitives";
import { api, errorMessage, formatDateTime, type ScheduleData, type ServerAction, type ServerData, type TemplateData } from "@/lib/api";

function environmentToText(environment: Record<string, string>) {
  return Object.entries(environment)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function parseEnvironment(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    result[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1);
  }
  return result;
}

function ServerConfiguration({
  server,
  template,
  disabled,
  onSaved,
}: {
  server: ServerData;
  template: TemplateData | null;
  disabled: boolean;
  onSaved: () => void;
}) {
  const containerPort = template?.container?.ports?.[0]?.container;
  const [name, setName] = useState(server.name);
  const [memory, setMemory] = useState(String(server.resources?.memory ?? ""));
  const [cpu, setCpu] = useState(String(server.resources?.cpu ?? ""));
  const [port, setPort] = useState(containerPort ? String(server.ports?.[String(containerPort)] ?? "") : "");
  const [environment, setEnvironment] = useState(environmentToText(server.environment));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setConfirmOpen(false);
    setBusy(true);
    try {
      await api.updateServer(server.id, {
        name,
        environment: parseEnvironment(environment),
        resources: { ...(memory ? { memory } : {}), ...(cpu ? { cpu: Number(cpu) } : {}) },
        ports: containerPort && port ? { [String(containerPort)]: Number(port) } : {},
      });
      toast.success("Configuration appliquée", { description: "Le conteneur a été recréé avec les nouveaux paramètres." });
      onSaved();
    } catch (error) {
      toast.error(errorMessage(error, "Mise à jour impossible"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-panel">
      <div className="panel-head">
        <div>
          <h2>Configuration</h2>
          <span>Toute modification recrée le conteneur Docker. Le volume et ses fichiers sont conservés.</span>
        </div>
        <Button size="sm" className="primary-button" onClick={() => setConfirmOpen(true)} disabled={disabled || busy}>
          <Save />
          Appliquer
        </Button>
      </div>
      <div className="config-grid">
        <label>
          <span>Nom</span>
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
        </label>
        <label>
          <span>Mémoire</span>
          <Input value={memory} onChange={(event) => setMemory(event.target.value)} placeholder={template?.resources?.memory ?? "Ex. 4G"} />
        </label>
        <label>
          <span>CPU</span>
          <Input type="number" min="0.1" step="0.1" value={cpu} onChange={(event) => setCpu(event.target.value)} placeholder={String(template?.resources?.cpu ?? "1")} />
        </label>
        <label>
          <span>Port public {containerPort ? `(conteneur ${containerPort})` : ""}</span>
          <Input type="number" min="1" max="65535" value={port} onChange={(event) => setPort(event.target.value)} disabled={!containerPort} placeholder="Défaut du template" />
        </label>
      </div>
      <label className="config-environment">
        <span>Variables d’environnement — une par ligne</span>
        <Textarea className="env-editor" value={environment} onChange={(event) => setEnvironment(event.target.value)} spellCheck={false} />
      </label>
      <div className="settings-grid">
        <div>
          <span>Image OCI</span>
          <b>{server.runtime}</b>
        </div>
        <div>
          <span>Conteneur</span>
          <b>{server.containerName ?? "non provisionné"}</b>
        </div>
        <div>
          <span>Volume</span>
          <b>data/servers/{server.id}/files</b>
        </div>
        <div>
          <span>Créé le</span>
          <b>{formatDateTime(server.createdAt)}</b>
        </div>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Recréer le conteneur ?"
        description="Les nouveaux paramètres sont appliqués en supprimant puis recréant le conteneur Docker. Le serveur sera brièvement interrompu ; les fichiers du volume ne sont pas touchés."
        confirmLabel="Appliquer"
        onConfirm={() => void save()}
      />
    </div>
  );
}

export function ServerDetail({
  server,
  template,
  schedules,
  disabled,
  busy,
  onBack,
  onAction,
  onDeleted,
  onChanged,
}: {
  server: ServerData;
  template: TemplateData | null;
  schedules: ScheduleData[];
  disabled: boolean;
  busy: boolean;
  onBack: () => void;
  onAction: (id: number, action: ServerAction) => void;
  onDeleted: () => void;
  onChanged: () => void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const running = server.status === "online" || server.status === "starting";

  const backup = async () => {
    const pending = toast.loading("Archivage du volume…");
    try {
      const result = await api.createBackup(server.id);
      toast.success(`Backup créé : ${result.backup.name}`, { id: pending });
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Backup impossible"), { id: pending });
    }
  };

  const remove = async () => {
    setDeleteOpen(false);
    try {
      await api.deleteServer(server.id, deleteFiles);
      toast.success("Serveur supprimé");
      onDeleted();
    } catch (error) {
      toast.error(errorMessage(error, "Suppression impossible"));
    }
  };

  return (
    <div className="page-stack server-detail">
      <button className="back-link" onClick={onBack}>
        ← Tous les serveurs
      </button>

      <section className="detail-heading">
        <div className="detail-identity">
          <span className="server-avatar large" style={{ color: server.accent, background: `${server.accent}12`, borderColor: `${server.accent}40` }}>
            {server.icon}
          </span>
          <div>
            <div>
              <h1>{server.name}</h1>
              <StatusBadge status={server.status} />
            </div>
            <p>
              {server.runtime} · {server.version} · Port {server.port || "—"}
              {server.exitCode ? ` · code de sortie ${server.exitCode}` : ""}
            </p>
          </div>
        </div>
        <div className="detail-actions">
          <Button variant="outline" onClick={() => void backup()} disabled={disabled}>
            <Archive />
            Backup
          </Button>
          {running ? (
            <>
              <Button variant="outline" onClick={() => onAction(server.id, "restart")} disabled={disabled || busy}>
                <RotateCcw />
                Redémarrer
              </Button>
              <Button variant="outline" onClick={() => onAction(server.id, "stop")} disabled={disabled || busy}>
                <Square />
                Arrêter
              </Button>
              <Button variant="destructive" size="icon" aria-label="Forcer l’arrêt" title="Forcer l’arrêt (kill)" onClick={() => onAction(server.id, "kill")} disabled={disabled || busy}>
                <Power />
              </Button>
            </>
          ) : (
            <Button className="primary-button" onClick={() => onAction(server.id, "start")} disabled={disabled || busy}>
              <Play />
              Démarrer
            </Button>
          )}
          <Button variant="outline" size="icon" aria-label="Supprimer le serveur" title="Supprimer le serveur" onClick={() => setDeleteOpen(true)} disabled={disabled}>
            <Trash2 />
          </Button>
        </div>
      </section>

      {server.missingTemplate && (
        <div className="offline-banner">
          <Code2 />
          <span>
            <b>Template introuvable</b>
            Le template <code>{server.templateId}</code> n’existe plus dans <code>templates/</code>. Réimportez-le pour pouvoir reconfigurer ce serveur.
          </span>
        </div>
      )}

      <section className="detail-metrics">
        <div>
          <span>
            <Cpu />
            CPU
          </span>
          <b>{server.cpu.toFixed(1)}%</b>
          <Progress value={Math.min(100, server.cpu)} />
        </div>
        <div>
          <span>
            <MemoryStick />
            Mémoire
          </span>
          <b>
            {server.ramUsed} <small>/ {server.ramTotal}</small>
          </b>
          <Progress value={Math.min(100, server.ram)} />
        </div>
        <div>
          <span>
            <HardDrive />
            Disque lu
          </span>
          <b>{server.disk}</b>
          <small>Réseau {server.network}</small>
        </div>
        <div>
          <span>
            <Clock3 />
            Uptime
          </span>
          <b>{server.uptime}</b>
          <small>{server.startedAt ? `Depuis ${formatDateTime(server.startedAt)}` : "Conteneur arrêté"}</small>
        </div>
      </section>

      <Tabs defaultValue="console" className="detail-tabs">
        <TabsList variant="line">
          <TabsTrigger value="console">
            <TerminalSquare />
            Console
          </TabsTrigger>
          <TabsTrigger value="files">
            <Folder />
            Fichiers
          </TabsTrigger>
          <TabsTrigger value="config">
            <Code2 />
            Configuration
          </TabsTrigger>
          <TabsTrigger value="automation">
            <Clock3 />
            Automatisation
          </TabsTrigger>
          <TabsTrigger value="network">
            <Network />
            Réseau
          </TabsTrigger>
        </TabsList>

        <TabsContent value="console">
          <ConsolePanel server={server} disabled={disabled} />
        </TabsContent>
        <TabsContent value="files">
          <FileManager key={server.id} serverId={server.id} disabled={disabled} />
        </TabsContent>
        <TabsContent value="config">
          <ServerConfiguration key={`${server.id}-${server.name}`} server={server} template={template} disabled={disabled || server.missingTemplate} onSaved={onChanged} />
        </TabsContent>
        <TabsContent value="automation">
          <AutomationPanel serverId={server.id} schedules={schedules} disabled={disabled} onChanged={onChanged} />
        </TabsContent>
        <TabsContent value="network">
          <div className="settings-panel">
            <div className="panel-head">
              <div>
                <h2>Réseau</h2>
                <span>Ports publiés par le template et appliqués au conteneur.</span>
              </div>
            </div>
            <div className="settings-grid">
              {(template?.container?.ports ?? []).map((templatePort) => (
                <div key={templatePort.container}>
                  <span>
                    Conteneur {templatePort.container}/{templatePort.protocol ?? "tcp"}
                  </span>
                  <b>hôte {server.ports?.[String(templatePort.container)] ?? templatePort.host ?? templatePort.container}</b>
                </div>
              ))}
              <div>
                <span>Adresse locale</span>
                <b>http://localhost:{server.port || "—"}</b>
              </div>
              <div>
                <span>Politique de redémarrage</span>
                <b>unless-stopped</b>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Supprimer « ${server.name} » ?`}
        description="Le conteneur Docker est supprimé et les tâches planifiées associées sont retirées."
        confirmLabel="Supprimer"
        destructive
        onConfirm={() => void remove()}
      >
        <label className="confirm-option">
          <input type="checkbox" checked={deleteFiles} onChange={(event) => setDeleteFiles(event.target.checked)} />
          <span>
            Supprimer aussi le volume <code>data/servers/{server.id}</code> — irréversible, les backups existants sont conservés.
          </span>
        </label>
      </ConfirmDialog>
    </div>
  );
}
