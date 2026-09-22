"use client";

import { useState } from "react";
import { Activity, Archive, ChevronRight, Clock3, DatabaseBackup, Download, FileJson, Import, Pencil, Plus, Server, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, EmptyState } from "@/components/pinpanel/primitives";
import { ServerRow } from "@/components/pinpanel/dashboard";
import {
  api,
  downloadFromApi,
  errorMessage,
  formatBytes,
  formatDateTime,
  type ActivityEvent,
  type BackupData,
  type ServerAction,
  type ServerData,
  type TemplateData,
} from "@/lib/api";

export function ServersView({
  servers,
  query,
  busyId,
  onOpen,
  onAction,
  onCreate,
}: {
  servers: ServerData[];
  query: string;
  busyId: number | null;
  onOpen: (id: number) => void;
  onAction: (id: number, action: ServerAction) => void;
  onCreate: () => void;
}) {
  return (
    <div className="page-stack">
      <section className="page-heading">
        <div>
          <p className="eyebrow">CONTENEURS DOCKER</p>
          <h1>Serveurs</h1>
          <p>Chaque serveur est un conteneur réel créé depuis un template JSON.</p>
        </div>
        <Button className="primary-button" onClick={onCreate}>
          <Plus />
          Nouveau serveur
        </Button>
      </section>
      <div className="panel servers-panel">
        {servers.length ? (
          <div className="server-list">
            {servers.map((server) => (
              <ServerRow key={server.id} server={server} busy={busyId === server.id} onOpen={() => onOpen(server.id)} onAction={(action) => onAction(server.id, action)} />
            ))}
          </div>
        ) : (
          <EmptyState icon={Server} title="Aucun serveur">
            {query ? `Aucun résultat pour « ${query} ».` : "Créez votre premier conteneur depuis un template."}
          </EmptyState>
        )}
      </div>
    </div>
  );
}

export function TemplatesView({
  templates,
  disabled,
  onUse,
  onEdit,
  onImport,
  onCreate,
  onChanged,
}: {
  templates: TemplateData[];
  disabled: boolean;
  onUse: (id: string) => void;
  onEdit: (template: TemplateData) => void;
  onImport: () => void;
  onCreate: () => void;
  onChanged: () => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<TemplateData | null>(null);

  const exportTemplate = (template: TemplateData) => {
    const payload = JSON.stringify(template, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${template.id}.pinpanel.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    toast.success(`${template.name} exporté`);
  };

  const remove = async () => {
    const template = pendingDelete;
    setPendingDelete(null);
    if (!template) return;
    try {
      await api.deleteTemplate(template.id);
      toast.success(`${template.name} supprimé`);
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Suppression impossible"));
    }
  };

  return (
    <div className="page-stack">
      <section className="page-heading">
        <div>
          <p className="eyebrow">REGISTRY LOCAL</p>
          <h1>Templates</h1>
          <p>Des définitions JSON portables pour provisionner n’importe quel service.</p>
        </div>
        <div className="heading-actions">
          <Button variant="outline" onClick={onImport}>
            <Import />
            Importer
          </Button>
          <Button className="primary-button" onClick={onCreate} disabled={disabled}>
            <Plus />
            Créer un template
          </Button>
        </div>
      </section>

      <div className="template-callout">
        <div>
          <FileJson />
          <span>
            <b>Aucun type de serveur codé en dur</b>
            <p>Le moteur interprète l’image, la commande, les ports, les fichiers initiaux et les limites depuis le template.</p>
          </span>
        </div>
        <code>pinpanel.template/v1</code>
      </div>

      {templates.length ? (
        <section className="template-grid">
          {templates.map((template) => (
            <article className="template-card" key={template.id}>
              <div className="template-card-top">
                <span className="template-icon large" style={{ color: template.accent, borderColor: `${template.accent}55`, background: `${template.accent}10` }}>
                  {template.icon || "_"}
                </span>
                <span className="template-card-actions">
                  <button onClick={() => onEdit(template)} aria-label={`Modifier ${template.name}`}>
                    <Pencil />
                  </button>
                  <button onClick={() => setPendingDelete(template)} aria-label={`Supprimer ${template.name}`} disabled={disabled}>
                    <Trash2 />
                  </button>
                </span>
              </div>
              <h2>{template.name}</h2>
              <p>{template.description ?? "Aucune description."}</p>
              <dl>
                <div>
                  <dt>Image</dt>
                  <dd>{template.image}</dd>
                </div>
                <div>
                  <dt>Ressources</dt>
                  <dd>
                    {template.resources?.memory ?? "—"} · {template.resources?.cpu ?? "—"} CPU
                  </dd>
                </div>
                <div>
                  <dt>Ports</dt>
                  <dd>{(template.container?.ports ?? []).map((port) => `${port.container}/${port.protocol ?? "tcp"}`).join(", ") || "aucun"}</dd>
                </div>
              </dl>
              <div className="template-actions">
                <Button variant="outline" size="sm" onClick={() => exportTemplate(template)}>
                  <Download />
                  Exporter
                </Button>
                <Button size="sm" className="primary-button" onClick={() => onUse(template.id)} disabled={disabled}>
                  Utiliser <ChevronRight />
                </Button>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <EmptyState icon={FileJson} title="Aucun template">
          {disabled ? "L’agent doit être connecté pour lire le dossier templates/." : "Importez un fichier JSON ou créez un template."}
        </EmptyState>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="Supprimer ce template ?"
        description={<>Le fichier <code>templates/{pendingDelete?.id}.json</code> sera supprimé de l’hôte. Les serveurs existants qui l’utilisent bloquent la suppression.</>}
        confirmLabel="Supprimer"
        destructive
        onConfirm={() => void remove()}
      />
    </div>
  );
}

export function BackupsView({
  backups,
  servers,
  disabled,
  onChanged,
}: {
  backups: BackupData[];
  servers: ServerData[];
  disabled: boolean;
  onChanged: () => void;
}) {
  const [pendingRestore, setPendingRestore] = useState<BackupData | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BackupData | null>(null);
  const [busy, setBusy] = useState(false);
  const total = backups.reduce((sum, item) => sum + item.size, 0);

  const createAll = async () => {
    if (!servers.length) {
      toast.error("Aucun serveur à sauvegarder");
      return;
    }
    setBusy(true);
    const pending = toast.loading(`Archivage de ${servers.length} volume(s)…`);
    let completed = 0;
    const failures: string[] = [];
    for (const server of servers) {
      try {
        await api.createBackup(server.id);
        completed++;
      } catch (error) {
        failures.push(`${server.name}: ${errorMessage(error)}`);
      }
    }
    onChanged();
    setBusy(false);
    if (failures.length) toast.error(`${completed} backup(s) créé(s), ${failures.length} en échec`, { id: pending, description: failures.join(" · ") });
    else toast.success(`${completed} backup(s) créé(s)`, { id: pending });
  };

  const restore = async () => {
    const backup = pendingRestore;
    setPendingRestore(null);
    if (!backup) return;
    const pending = toast.loading("Restauration en cours…");
    try {
      await api.restoreBackup(backup.name);
      toast.success("Volume restauré", { id: pending });
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Restauration impossible"), { id: pending });
    }
  };

  const remove = async () => {
    const backup = pendingDelete;
    setPendingDelete(null);
    if (!backup) return;
    try {
      await api.deleteBackup(backup.name);
      toast.success("Backup supprimé");
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Suppression impossible"));
    }
  };

  return (
    <div className="page-stack">
      <section className="page-heading">
        <div>
          <p className="eyebrow">VOLUMES PERSISTANTS</p>
          <h1>Backups</h1>
          <p>Archives tar.gz réelles des volumes de vos conteneurs.</p>
        </div>
        <Button className="primary-button" onClick={() => void createAll()} disabled={disabled || busy}>
          <Archive />
          Sauvegarder tous les serveurs
        </Button>
      </section>

      <div className="backup-summary">
        <div>
          <DatabaseBackup />
          <span>
            <b>{formatBytes(total)}</b>
            <small>Stockage utilisé</small>
          </span>
        </div>
        <div>
          <Clock3 />
          <span>
            <b>{backups.length}</b>
            <small>Points de restauration</small>
          </span>
        </div>
        <div>
          <ShieldCheck />
          <span>
            <b>{servers.length}</b>
            <small>Volumes gérés</small>
          </span>
        </div>
      </div>

      <div className="panel backup-panel">
        <div className="backup-table">
          <div className="backup-row header">
            <span>Serveur</span>
            <span>Date</span>
            <span>Taille</span>
            <span>Archive</span>
            <span />
          </div>
          {backups.length ? (
            backups.map((backup) => (
              <div className="backup-row" key={backup.name}>
                <span>
                  <Archive />
                  {backup.serverName}
                  {backup.orphan ? <em className="orphan-tag">orphelin</em> : null}
                </span>
                <span>{formatDateTime(backup.createdAt)}</span>
                <span>{formatBytes(backup.size)}</span>
                <span>
                  <code>{backup.name}</code>
                </span>
                <span className="backup-actions">
                  <Button size="sm" variant="outline" onClick={() => setPendingRestore(backup)} disabled={disabled || backup.orphan}>
                    Restaurer
                  </Button>
                  <button
                    aria-label="Télécharger l’archive"
                    onClick={() => void downloadFromApi(`/api/backups/${encodeURIComponent(backup.name)}/download`, backup.name).catch((error) => toast.error(errorMessage(error)))}
                  >
                    <Download />
                  </button>
                  <button aria-label="Supprimer l’archive" onClick={() => setPendingDelete(backup)} disabled={disabled}>
                    <Trash2 />
                  </button>
                </span>
              </div>
            ))
          ) : (
            <EmptyState icon={Archive} title="Aucun backup">
              Créez votre premier point de restauration depuis un serveur ou avec le bouton ci-dessus.
            </EmptyState>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={pendingRestore !== null}
        onOpenChange={(open) => !open && setPendingRestore(null)}
        title="Restaurer ce backup ?"
        description={<>Les fichiers actuels de « {pendingRestore?.serverName} » seront remplacés par le contenu de l’archive. Le conteneur est arrêté puis relancé automatiquement.</>}
        confirmLabel="Restaurer"
        destructive
        onConfirm={() => void restore()}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="Supprimer cette archive ?"
        description={<>L’archive <code>{pendingDelete?.name}</code> sera définitivement supprimée de l’hôte.</>}
        confirmLabel="Supprimer"
        destructive
        onConfirm={() => void remove()}
      />
    </div>
  );
}

const ACTIVITY_LABELS: Record<string, string> = {
  "server.create": "a créé le serveur",
  "server.update": "a reconfiguré",
  "server.delete": "a supprimé le serveur",
  "server.start": "a démarré",
  "server.stop": "a arrêté",
  "server.restart": "a redémarré",
  "server.kill": "a forcé l’arrêt de",
  "server.command": "a exécuté une commande sur",
  "backup.create": "a sauvegardé",
  "backup.restore": "a restauré",
  "backup.delete": "a supprimé l’archive",
  "schedule.create": "a planifié une tâche sur",
  "schedule.update": "a modifié une tâche de",
  "schedule.delete": "a supprimé une tâche",
  "schedule.failed": "échec d’une tâche planifiée sur",
  "template.save": "a enregistré le template",
  "template.delete": "a supprimé le template",
  "file.write": "a modifié un fichier de",
  "file.delete": "a supprimé un fichier de",
};

export function ActivityView({ activity }: { activity: ActivityEvent[] }) {
  return (
    <div className="page-stack">
      <section className="page-heading">
        <div>
          <p className="eyebrow">JOURNAL D’AUDIT</p>
          <h1>Activité</h1>
          <p>Opérations réellement effectuées par l’agent sur l’infrastructure.</p>
        </div>
      </section>
      <div className="panel activity-panel">
        {activity.length ? (
          activity.map((event) => (
            <div className={`activity-row ${event.level}`} key={event.id}>
              <time>{formatDateTime(event.at)}</time>
              <span className="activity-avatar">{event.actor.slice(0, 1)}</span>
              <p>
                <b>{event.actor}</b> {ACTIVITY_LABELS[event.action] ?? event.action} <strong>{event.target ?? ""}</strong>
                {event.detail ? <small>{event.detail}</small> : null}
              </p>
              <span className="activity-kind">{event.action.split(".")[0]}</span>
            </div>
          ))
        ) : (
          <EmptyState icon={Activity} title="Journal vide">
            Les créations, actions, backups et modifications de fichiers apparaîtront ici.
          </EmptyState>
        )}
      </div>
    </div>
  );
}
