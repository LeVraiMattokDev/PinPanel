"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AgentBanner, NAV_ITEMS, SecurityHint, Sidebar, Topbar, type View } from "@/components/pinpanel/layout";
import { Dashboard } from "@/components/pinpanel/dashboard";
import { CreateServerDialog, SettingsDialog, TemplateEditorDialog } from "@/components/pinpanel/dialogs";
import { ServerDetail } from "@/components/pinpanel/server-detail";
import { ActivityView, BackupsView, ServersView, TemplatesView } from "@/components/pinpanel/views";
import { api, errorMessage, type ServerAction, type TemplateData } from "@/lib/api";
import { panel, usePanel } from "@/lib/store";

export default function Home() {
  const state = usePanel();
  const [view, setView] = useState<View>("overview");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preselectedTemplate, setPreselectedTemplate] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => panel.start(), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
      if (event.key === "Escape" && document.activeElement === searchRef.current) {
        setQuery("");
        searchRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const connected = state.agent === "connected";
  const servers = state.servers;
  const selected = servers.find((server) => server.id === selectedId) ?? null;
  const filtered = useMemo(
    () => servers.filter((server) => `${server.name} ${server.template} ${server.runtime}`.toLowerCase().includes(query.trim().toLowerCase())),
    [servers, query],
  );

  const runAction = useCallback(
    async (id: number, action: ServerAction) => {
      const server = servers.find((item) => item.id === id);
      setBusyId(id);
      try {
        await api.action(id, action);
        toast.success(`« ${server?.name ?? id} » : ${action}`);
      } catch (error) {
        toast.error(errorMessage(error, "Action impossible"));
      } finally {
        setBusyId(null);
        await panel.refresh();
      }
    },
    [servers],
  );

  const openServer = useCallback((id: number) => {
    setSelectedId(id);
    setView("servers");
  }, []);

  // Expose les opérations principales aux agents compatibles WebMCP (navigator.modelContext).
  useEffect(() => {
    type WebMcpTool = {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      execute: (input: Record<string, unknown>) => Promise<{ content: { type: string; text: string }[] }>;
    };
    type WebMcpContext = { registerTool: (tool: WebMcpTool) => void; unregisterTool?: (name: string) => void };
    const context = (navigator as Navigator & { modelContext?: WebMcpContext }).modelContext;
    if (!context) return;
    const reply = (value: unknown) => Promise.resolve({ content: [{ type: "text", text: JSON.stringify(value) }] });
    context.registerTool({
      name: "list_servers",
      description: "Liste les serveurs PinPanel et leur état réel.",
      inputSchema: { type: "object", properties: {} },
      execute: async () => {
        const payload = await api.servers().catch(() => ({ servers: [] }));
        return reply(payload.servers.map(({ id, name, template, status, cpu, ram, port }) => ({ id, name, template, status, cpu, ram, port })));
      },
    });
    context.registerTool({
      name: "set_server_state",
      description: "Démarre, arrête, redémarre ou force l’arrêt d’un serveur PinPanel.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "number" }, action: { type: "string", enum: ["start", "stop", "restart", "kill"] } },
        required: ["id", "action"],
      },
      execute: async (input) => {
        try {
          const result = await api.action(Number(input.id), String(input.action) as ServerAction);
          await panel.refresh();
          return reply({ ok: true, server: { id: result.server.id, status: result.server.status } });
        } catch (error) {
          return reply({ ok: false, error: errorMessage(error) });
        }
      },
    });
    context.registerTool({
      name: "open_template_registry",
      description: "Ouvre la bibliothèque de templates PinPanel.",
      inputSchema: { type: "object", properties: {} },
      execute: async () => {
        setSelectedId(null);
        setView("templates");
        const payload = await api.templates().catch(() => ({ templates: [] }));
        return reply({ ok: true, templates: payload.templates.map(({ id, name, image }) => ({ id, name, image })) });
      },
    });
    return () => {
      context.unregisterTool?.("list_servers");
      context.unregisterTool?.("set_server_state");
      context.unregisterTool?.("open_template_registry");
    };
  }, []);

  const importTemplate = async (file?: File) => {
    if (!file) return;
    try {
      const content = await file.text();
      JSON.parse(content);
      setTemplateDraft(content);
      setTemplateOpen(true);
    } catch {
      toast.error("Ce fichier JSON n’est pas valide");
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  };

  const editTemplate = (template: TemplateData) => {
    setTemplateDraft(JSON.stringify(template, null, 2));
    setTemplateOpen(true);
  };

  const title = selected ? selected.name : (NAV_ITEMS.find((item) => item.id === view)?.label ?? "Vue d’ensemble");

  return (
    <div className="app-shell">
      <Sidebar
        view={selected ? null : view}
        onView={(next) => {
          setView(next);
          setSelectedId(null);
        }}
        serverCount={servers.length}
        agent={state.agent}
        info={state.info}
        onRefresh={() => void panel.refresh({ aux: true })}
        onSettings={() => setSettingsOpen(true)}
      />

      <main className="main-area">
        <Topbar title={title} query={query} onQuery={setQuery} onCreate={() => setCreateOpen(true)} searchRef={searchRef} canCreate={connected} />
        <div className="content-wrap">
          <AgentBanner agent={state.agent} error={state.error} updatedAt={state.updatedAt} />
          {selected ? (
            <ServerDetail
              server={selected}
              template={state.templates.find((template) => template.id === selected.templateId) ?? null}
              schedules={state.schedules}
              disabled={!connected}
              busy={busyId === selected.id}
              onBack={() => setSelectedId(null)}
              onAction={(id, action) => void runAction(id, action)}
              onDeleted={() => {
                setSelectedId(null);
                void panel.refresh({ aux: true });
              }}
              onChanged={() => void panel.refresh({ aux: true })}
            />
          ) : view === "servers" ? (
            <ServersView
              servers={filtered}
              query={query}
              busyId={busyId}
              onOpen={openServer}
              onAction={(id, action) => void runAction(id, action)}
              onCreate={() => setCreateOpen(true)}
            />
          ) : view === "templates" ? (
            <TemplatesView
              templates={state.templates}
              disabled={!connected}
              onUse={(id) => {
                setPreselectedTemplate(id);
                setCreateOpen(true);
              }}
              onEdit={editTemplate}
              onImport={() => importRef.current?.click()}
              onCreate={() => {
                setTemplateDraft(null);
                setTemplateOpen(true);
              }}
              onChanged={() => void panel.refreshAux()}
            />
          ) : view === "backups" ? (
            <BackupsView backups={state.backups} servers={servers} disabled={!connected} onChanged={() => void panel.refreshAux()} />
          ) : view === "activity" ? (
            <ActivityView activity={state.activity} />
          ) : (
            <Dashboard
              servers={filtered}
              allServers={servers}
              agent={state.agent}
              info={state.info}
              history={state.history}
              query={query}
              busyId={busyId}
              onOpen={openServer}
              onAction={(id, action) => void runAction(id, action)}
              onNavigate={(next) => {
                setView(next);
                setSelectedId(null);
              }}
            />
          )}
          <SecurityHint info={state.info} />
        </div>
      </main>

      <CreateServerDialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setPreselectedTemplate(null);
        }}
        templates={state.templates}
        preselected={preselectedTemplate}
        onCreated={(id) => {
          void panel.refresh({ aux: true });
          openServer(id);
        }}
      />
      <TemplateEditorDialog open={templateOpen} onOpenChange={setTemplateOpen} initial={templateDraft} onSaved={() => void panel.refreshAux()} />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} onApplied={() => void panel.refresh({ aux: true })} />
      <input ref={importRef} type="file" accept="application/json,.json" hidden onChange={(event) => void importTemplate(event.target.files?.[0])} />
    </div>
  );
}
