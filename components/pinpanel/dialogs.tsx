"use client";

import { useState } from "react";
import { PackagePlus, Save, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { parseEnvironment } from "@/components/pinpanel/server-detail";
import { api, defaultApiBase, errorMessage, getApiBase, getToken, setApiBase, setToken, type TemplateData } from "@/lib/api";

const BLANK_TEMPLATE = JSON.stringify(
  {
    id: "mon-service",
    name: "Mon service",
    description: "Décrivez ce que fait ce template.",
    image: "ubuntu:24.04",
    version: "24.04",
    icon: "U",
    accent: "#b7bdc8",
    container: { mountPath: "/app", workdir: "/app", ports: [{ container: 8080, host: 8080, protocol: "tcp" }] },
    start: ["sh", "./start.sh"],
    environment: { PORT: "8080" },
    seedFiles: { "start.sh": "#!/bin/sh\nexec sleep infinity\n" },
    resources: { cpu: 1, memory: "1G", disk: "5G" },
    console: { command: ["sh", "-lc", "{{COMMAND}}"] },
  },
  null,
  2,
);

export function CreateServerDialog({
  open,
  onOpenChange,
  templates,
  preselected,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TemplateData[];
  preselected: string | null;
  onCreated: (id: number) => void;
}) {
  const [templateId, setTemplateId] = useState(preselected ?? templates[0]?.id ?? "");
  const [name, setName] = useState("");
  const [port, setPort] = useState("");
  const [memory, setMemory] = useState("");
  const [cpu, setCpu] = useState("");
  const [environment, setEnvironment] = useState("");
  const [busy, setBusy] = useState(false);

  // Réinitialise le formulaire à l'ouverture (ajustement d'état pendant le rendu).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTemplateId(preselected ?? templates[0]?.id ?? "");
  }

  const template = templates.find((item) => item.id === templateId) ?? null;
  const containerPort = template?.container?.ports?.[0]?.container;

  const submit = async () => {
    if (!template) {
      toast.error("Sélectionnez un template");
      return;
    }
    setBusy(true);
    const pending = toast.loading("Création du conteneur Docker…");
    try {
      const result = await api.createServer({
        name: name.trim() || `Nouveau ${template.name}`,
        templateId: template.id,
        environment: parseEnvironment(environment),
        resources: { ...(memory ? { memory } : {}), ...(cpu ? { cpu: Number(cpu) } : {}) },
        ports: containerPort && port ? { [String(containerPort)]: Number(port) } : {},
      });
      toast.success(`« ${result.server.name} » provisionné`, { id: pending });
      onOpenChange(false);
      setName("");
      setPort("");
      setMemory("");
      setCpu("");
      setEnvironment("");
      onCreated(result.server.id);
    } catch (error) {
      toast.error(errorMessage(error, "Création impossible"), { id: pending });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="create-dialog">
        <DialogHeader>
          <DialogTitle>Créer un serveur</DialogTitle>
          <DialogDescription>
            Le template définit l’image et le runtime. Les champs ci-dessous surchargent les ressources et le port publié.
          </DialogDescription>
        </DialogHeader>

        <div className="dialog-field">
          <label htmlFor="server-name">Nom du serveur</label>
          <Input id="server-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={template ? `Nouveau ${template.name}` : "Ex. Serveur communautaire"} />
        </div>

        <div className="dialog-field">
          <label>Template</label>
          {templates.length ? (
            <div className="template-choice-grid">
              {templates.map((item) => (
                <button key={item.id} className={templateId === item.id ? "selected" : ""} onClick={() => setTemplateId(item.id)} type="button">
                  <span className="template-icon" style={{ color: item.accent, borderColor: `${item.accent}55` }}>
                    {item.icon || "_"}
                  </span>
                  <span>
                    <b>{item.name}</b>
                    <small>{item.image}</small>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="dialog-hint">Aucun template disponible — vérifiez que l’agent est connecté.</p>
          )}
        </div>

        <div className="resource-fields">
          <div className="dialog-field">
            <label htmlFor="server-port">Port public</label>
            <Input
              id="server-port"
              type="number"
              min="1"
              max="65535"
              value={port}
              onChange={(event) => setPort(event.target.value)}
              placeholder={containerPort ? String(containerPort) : "Défaut du template"}
              disabled={!containerPort}
            />
          </div>
          <div className="dialog-field">
            <label htmlFor="server-memory">Mémoire</label>
            <Input id="server-memory" value={memory} onChange={(event) => setMemory(event.target.value)} placeholder={template?.resources?.memory ?? "Ex. 4G"} />
          </div>
          <div className="dialog-field">
            <label htmlFor="server-cpu">CPU</label>
            <Input id="server-cpu" type="number" min="0.1" step="0.1" value={cpu} onChange={(event) => setCpu(event.target.value)} placeholder={String(template?.resources?.cpu ?? 1)} />
          </div>
        </div>

        <div className="dialog-field">
          <label htmlFor="server-env">Variables supplémentaires — une par ligne</label>
          <Textarea id="server-env" className="env-editor" value={environment} onChange={(event) => setEnvironment(event.target.value)} placeholder={"TZ=Europe/Zurich\nMON_SECRET=..."} />
        </div>

        <div className="provision-summary">
          <Zap />
          <span>
            <b>Provisionnement Docker réel</b>
            <small>Volume persistant, port publié et limites CPU/RAM appliqués à la création, puis démarrage automatique.</small>
          </span>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annuler
          </Button>
          <Button className="primary-button" onClick={() => void submit()} disabled={busy || !template}>
            <PackagePlus />
            Créer le serveur
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TemplateEditorDialog({
  open,
  onOpenChange,
  initial,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: string | null;
  onSaved: () => void;
}) {
  const [text, setText] = useState(initial ?? BLANK_TEMPLATE);
  const [error, setError] = useState<string | null>(null);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setText(initial ?? BLANK_TEMPLATE);
      setError(null);
    }
  }

  const save = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (parseError) {
      setError(`JSON invalide : ${errorMessage(parseError, "structure illisible")}`);
      return;
    }
    try {
      const result = await api.saveTemplate(parsed);
      toast.success(`Template « ${result.template.name} » enregistré sur l’hôte`);
      onOpenChange(false);
      onSaved();
    } catch (saveError) {
      setError(errorMessage(saveError, "Enregistrement impossible"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="template-dialog">
        <DialogHeader>
          <DialogTitle>Éditeur de template</DialogTitle>
          <DialogDescription>Format JSON portable — aucune logique de serveur n’est codée dans le panel.</DialogDescription>
        </DialogHeader>
        <Textarea className="json-editor" value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} aria-label="Définition JSON du template" />
        {error ? <p className="dialog-error">{error}</p> : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annuler
          </Button>
          <Button className="primary-button" onClick={() => void save()}>
            <Save />
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SettingsDialog({ open, onOpenChange, onApplied }: { open: boolean; onOpenChange: (open: boolean) => void; onApplied: () => void }) {
  const [base, setBase] = useState("");
  const [token, setTokenValue] = useState("");
  const [testing, setTesting] = useState(false);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setBase(getApiBase());
      setTokenValue(getToken());
    }
  }

  const apply = async () => {
    setApiBase(base || defaultApiBase);
    setToken(token);
    setTesting(true);
    try {
      const status = await api.status();
      toast.success(`Connecté à ${status.host.hostname}`, { description: status.docker.available ? `Docker ${status.docker.version}` : "Docker injoignable" });
      onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error, "Connexion impossible"));
    } finally {
      setTesting(false);
      onApplied();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Paramètres de connexion</DialogTitle>
          <DialogDescription>
            L’interface parle à l’agent local. Pour un accès distant, exposez l’agent derrière un reverse proxy TLS et renseignez le jeton
            <code> PINPANEL_TOKEN</code>.
          </DialogDescription>
        </DialogHeader>
        <div className="dialog-field">
          <label htmlFor="api-base">Adresse de l’agent</label>
          <Input id="api-base" value={base} onChange={(event) => setBase(event.target.value)} placeholder={defaultApiBase} spellCheck={false} />
        </div>
        <div className="dialog-field">
          <label htmlFor="api-token">Jeton d’accès</label>
          <Input id="api-token" type="password" value={token} onChange={(event) => setTokenValue(event.target.value)} placeholder="Laisser vide en accès local" autoComplete="off" />
        </div>
        <p className="dialog-hint">Le jeton est conservé dans le stockage local de ce navigateur, jamais envoyé ailleurs qu’à l’agent configuré.</p>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Fermer
          </Button>
          <Button className="primary-button" onClick={() => void apply()} disabled={testing}>
            Tester et enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
