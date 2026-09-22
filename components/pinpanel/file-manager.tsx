"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Download, FileCode2, Folder, FolderPlus, Home, Pencil, Plus, Save, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, EmptyState } from "@/components/pinpanel/primitives";
import { api, downloadFromApi, errorMessage, formatBytes, type DirectoryListing, type FileContent } from "@/lib/api";
import { createStore, useStore } from "@/lib/store";

type FileManagerState = {
  listing: DirectoryListing | null;
  file: FileContent | null;
  draft: string;
  dirty: boolean;
  loading: boolean;
  error: string | null;
};

const EMPTY: FileManagerState = { listing: null, file: null, draft: "", dirty: false, loading: true, error: null };

/** Encode un fichier en base64 sans saturer la pile d'appels sur les gros binaires. */
function toBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function joinPath(directory: string, name: string) {
  return directory ? `${directory}/${name}` : name;
}

export function FileManager({ serverId, disabled }: { serverId: number; disabled: boolean }) {
  const [store] = useState(() => createStore<FileManagerState>({ ...EMPTY }));
  const state = useStore(store);
  const [directory, setDirectory] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const loadDirectory = useCallback(
    async (path: string) => {
      store.set({ loading: true, error: null });
      try {
        const result = (await api.files(serverId, path || ".")) as DirectoryListing;
        store.set({ listing: result, loading: false });
      } catch (error) {
        store.set({ loading: false, error: errorMessage(error, "Dossier illisible") });
      }
    },
    [serverId, store],
  );

  // Le composant est monté avec `key={server.id}`: changer de serveur le réinitialise.
  useEffect(() => {
    void loadDirectory(directory);
  }, [loadDirectory, directory]);

  const openFile = async (path: string) => {
    try {
      const result = await api.files(serverId, path);
      if (result.type === "directory") {
        setDirectory(result.path);
        return;
      }
      store.set({ file: result, draft: result.content, dirty: false });
    } catch (error) {
      toast.error(errorMessage(error, "Lecture impossible"));
    }
  };

  const saveFile = async () => {
    const file = store.get().file;
    if (!file) return;
    try {
      await api.writeFile(serverId, file.path, store.get().draft);
      store.set({ dirty: false });
      toast.success(`${file.path} enregistré`);
      await loadDirectory(directory);
    } catch (error) {
      toast.error(errorMessage(error, "Écriture impossible"));
    }
  };

  const uploadFile = async (file?: File) => {
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await api.writeFile(serverId, joinPath(directory, file.name), toBase64(bytes), "base64");
      toast.success(`${file.name} envoyé (${formatBytes(file.size)})`);
      await loadDirectory(directory);
    } catch (error) {
      toast.error(errorMessage(error, "Upload impossible"));
    } finally {
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };

  const createFolder = async () => {
    const name = window.prompt("Nom du nouveau dossier");
    if (!name?.trim()) return;
    try {
      await api.createFolder(serverId, joinPath(directory, name.trim()));
      await loadDirectory(directory);
      toast.success("Dossier créé");
    } catch (error) {
      toast.error(errorMessage(error, "Création impossible"));
    }
  };

  const createFile = async () => {
    const name = window.prompt("Nom du nouveau fichier", "nouveau-fichier.txt");
    if (!name?.trim()) return;
    try {
      await api.writeFile(serverId, joinPath(directory, name.trim()), "");
      await loadDirectory(directory);
      await openFile(joinPath(directory, name.trim()));
    } catch (error) {
      toast.error(errorMessage(error, "Création impossible"));
    }
  };

  const renameEntry = async (name: string) => {
    const next = window.prompt("Nouveau nom", name);
    if (!next?.trim() || next === name) return;
    try {
      await api.renameFile(serverId, joinPath(directory, name), joinPath(directory, next.trim()));
      await loadDirectory(directory);
      toast.success("Renommé");
    } catch (error) {
      toast.error(errorMessage(error, "Renommage impossible"));
    }
  };

  const confirmDelete = async () => {
    const path = pendingDelete;
    setPendingDelete(null);
    if (!path) return;
    try {
      await api.deleteFile(serverId, path);
      if (store.get().file?.path === path) store.set({ file: null, draft: "", dirty: false });
      await loadDirectory(directory);
      toast.success("Supprimé");
    } catch (error) {
      toast.error(errorMessage(error, "Suppression impossible"));
    }
  };

  const download = async () => {
    const file = store.get().file;
    if (!file) return;
    try {
      await downloadFromApi(`/api/servers/${serverId}/files?path=${encodeURIComponent(file.path)}&download=1`, file.path.split("/").pop() || "fichier");
    } catch (error) {
      toast.error(errorMessage(error, "Téléchargement impossible"));
    }
  };

  const crumbs = useMemo(() => (directory ? directory.split("/") : []), [directory]);

  if (disabled) {
    return (
      <EmptyState icon={Folder} title="Volume indisponible">
        L’agent doit être connecté pour parcourir <code>data/servers/{serverId}/files</code>.
      </EmptyState>
    );
  }

  return (
    <div className="file-manager">
      <aside>
        <div className="file-tools">
          <button onClick={() => uploadRef.current?.click()} title="Envoyer un fichier">
            <Upload />
            Upload
          </button>
          <button onClick={() => void createFolder()} aria-label="Nouveau dossier" title="Nouveau dossier">
            <FolderPlus />
          </button>
          <button onClick={() => void createFile()} aria-label="Nouveau fichier" title="Nouveau fichier">
            <Plus />
          </button>
          <input ref={uploadRef} type="file" hidden onChange={(event) => void uploadFile(event.target.files?.[0])} />
        </div>
        <div className="file-breadcrumb">
          <button onClick={() => setDirectory("")} aria-label="Racine du volume">
            <Home />
          </button>
          {crumbs.map((crumb, index) => (
            <button key={`${crumb}-${index}`} onClick={() => setDirectory(crumbs.slice(0, index + 1).join("/"))}>
              <ChevronRight />
              {crumb}
            </button>
          ))}
        </div>
        <div className="file-list">
          {state.error && <p className="file-error">{state.error}</p>}
          {state.listing?.entries.length === 0 && !state.loading && <p className="file-empty">Dossier vide</p>}
          {state.listing?.entries.map((entry) => {
            const path = joinPath(directory, entry.name);
            const active = state.file?.path === path;
            return (
              <div className={`file-item ${active ? "active" : ""}`} key={entry.name}>
                <button
                  className="file-open"
                  onClick={() => (entry.directory ? setDirectory(path) : void openFile(path))}
                  title={`${entry.name} — ${formatBytes(entry.size)}`}
                >
                  {entry.directory ? <Folder /> : <FileCode2 />}
                  <span>{entry.name}</span>
                  {!entry.directory && <em>{formatBytes(entry.size)}</em>}
                </button>
                <span className="file-item-actions">
                  <button onClick={() => void renameEntry(entry.name)} aria-label={`Renommer ${entry.name}`}>
                    <Pencil />
                  </button>
                  <button onClick={() => setPendingDelete(path)} aria-label={`Supprimer ${entry.name}`}>
                    <Trash2 />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      </aside>

      <div className="file-editor">
        <div>
          <span>
            {state.file ? state.file.path : "Aucun fichier ouvert"}
            {state.dirty ? " •" : ""}
          </span>
          <span>
            <button onClick={() => void download()} disabled={!state.file}>
              <Download />
              Télécharger
            </button>
            <button onClick={() => void saveFile()} disabled={!state.file || state.file.binary || !state.dirty}>
              <Save />
              Enregistrer
            </button>
          </span>
        </div>
        {state.file?.binary ? (
          <div className="file-binary">
            <FileCode2 />
            <p>
              Fichier binaire de {formatBytes(state.file.size)} — l’édition en ligne est désactivée pour éviter toute corruption. Utilisez le téléchargement
              puis l’upload.
            </p>
          </div>
        ) : (
          <textarea
            value={state.draft}
            spellCheck={false}
            disabled={!state.file}
            onChange={(event) => store.set({ draft: event.target.value, dirty: true })}
            placeholder="Sélectionnez un fichier à gauche pour l’éditer."
          />
        )}
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="Supprimer définitivement ?"
        description={
          <>
            <code>{pendingDelete}</code> sera supprimé du volume du serveur. Cette action est irréversible — pensez à créer un backup au préalable.
          </>
        }
        confirmLabel="Supprimer"
        destructive
        onConfirm={() => void confirmDelete()}
      />
      {state.loading && !state.listing ? <p className="file-loading">Chargement…</p> : null}
      {!state.listing && !state.loading && !state.error ? (
        <Button variant="outline" size="sm" onClick={() => void loadDirectory(directory)}>
          Réessayer
        </Button>
      ) : null}
    </div>
  );
}
