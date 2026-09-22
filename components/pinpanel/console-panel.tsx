"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, type ServerData } from "@/lib/api";
import { createStore, useStore } from "@/lib/store";

export type LogLine = { time: string; level: string; message: string };

type ConsoleState = { lines: LogLine[]; error: string | null };

// Séquences ANSI de couleur émises par beaucoup d'images Docker.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Docker préfixe chaque ligne d'un horodatage RFC3339 quand `--timestamps` est utilisé. */
export function parseLogs(raw: string): LogLine[] {
  return raw
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const clean = line.replace(ANSI, "");
      const match = clean.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)\s+(.*)$/);
      const message = match?.[2] ?? clean;
      const stamp = match?.[1] ? new Date(match[1]) : null;
      return {
        time: stamp && !Number.isNaN(stamp.getTime()) ? stamp.toLocaleTimeString("fr-FR", { hour12: false }) : "--:--:--",
        level: detectLevel(message),
        message,
      };
    });
}

function detectLevel(message: string) {
  if (/\b(error|erreur|fatal|exception|severe)\b/i.test(message)) return "error";
  if (/\b(warn|warning|attention)\b/i.test(message)) return "warn";
  if (/\b(done|ready|started|listening|success)\b/i.test(message)) return "success";
  if (/\bjoined the game\b/i.test(message)) return "join";
  return "info";
}

export function ConsolePanel({ server, disabled }: { server: ServerData; disabled: boolean }) {
  const [store] = useState(() => createStore<ConsoleState>({ lines: [], error: null }));
  const state = useStore(store);
  const [paused, setPaused] = useState(false);
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);

  const load = useCallback(async () => {
    try {
      const payload = await api.logs(server.id, 500);
      store.set({ lines: parseLogs(payload.logs), error: null });
    } catch (error) {
      store.set({ error: errorMessage(error, "Logs indisponibles") });
    }
  }, [server.id, store]);

  useEffect(() => {
    if (disabled || paused) return;
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [disabled, paused, load]);

  useEffect(() => {
    const body = bodyRef.current;
    if (body && pinnedToBottom.current) body.scrollTop = body.scrollHeight;
  }, [state.lines]);

  const sendCommand = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text) return;
    setCommand("");
    setHistory((current) => [text, ...current].slice(0, 30));
    setHistoryIndex(-1);
    try {
      const result = await api.command(server.id, text);
      toast.success("Commande envoyée au conteneur", { description: result.output?.slice(0, 200) || undefined });
      await load();
    } catch (error) {
      toast.error(errorMessage(error, "Commande impossible"));
    }
  };

  const navigateHistory = (direction: 1 | -1) => {
    if (!history.length) return;
    const next = Math.min(history.length - 1, Math.max(-1, historyIndex + direction));
    setHistoryIndex(next);
    setCommand(next === -1 ? "" : history[next]);
  };

  return (
    <div className="terminal">
      <div className="terminal-head">
        <span>
          <i className="online-dot" />
          Logs Docker · {paused ? "en pause" : "actualisation 2 s"}
          {state.error ? ` · ${state.error}` : ""}
        </span>
        <span className="terminal-head-actions">
          <button onClick={() => setPaused((value) => !value)} aria-label={paused ? "Reprendre le flux" : "Mettre le flux en pause"}>
            {paused ? <Play /> : <Pause />}
            {paused ? "Reprendre" : "Pause"}
          </button>
          <button onClick={() => void load()} disabled={disabled}>
            <RefreshCw />
            Actualiser
          </button>
          <button onClick={() => store.set({ lines: [] })}>
            <Trash2 />
            Effacer
          </button>
        </span>
      </div>
      <div
        className="terminal-body"
        ref={bodyRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          pinnedToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        }}
      >
        {state.lines.length ? (
          state.lines.map((line, index) => (
            <div key={`${line.time}-${index}`} className={line.level}>
              <time>{line.time}</time>
              <code>{line.message}</code>
            </div>
          ))
        ) : (
          <div>
            <time>--:--:--</time>
            <code>{disabled ? "Agent hors ligne." : "Aucun log pour l’instant."}</code>
          </div>
        )}
      </div>
      <form className="terminal-input" onSubmit={(event) => void sendCommand(event)}>
        <span>&gt;</span>
        <input
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp") {
              event.preventDefault();
              navigateHistory(1);
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              navigateHistory(-1);
            }
          }}
          placeholder={server.status === "online" ? "Entrer une commande…" : "Le serveur doit être démarré"}
          aria-label="Commande à envoyer au conteneur"
          disabled={disabled || server.status !== "online"}
        />
        <button type="submit" className="terminal-send" disabled={disabled || server.status !== "online" || !command.trim()}>
          Entrée
        </button>
      </form>
    </div>
  );
}
