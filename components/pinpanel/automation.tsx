"use client";

import { useState } from "react";
import { Clock3, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { EmptyState } from "@/components/pinpanel/primitives";
import { api, errorMessage, formatDateTime, type ScheduleAction, type ScheduleData } from "@/lib/api";

const ACTION_LABELS: Record<ScheduleAction, string> = {
  backup: "Backup du volume",
  restart: "Redémarrage",
  start: "Démarrage",
  stop: "Arrêt",
};

const DAYS = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];

export function AutomationPanel({
  serverId,
  schedules,
  disabled,
  onChanged,
}: {
  serverId: number;
  schedules: ScheduleData[];
  disabled: boolean;
  onChanged: () => void;
}) {
  const [action, setAction] = useState<ScheduleAction>("backup");
  const [time, setTime] = useState("03:30");
  const [day, setDay] = useState("*");
  const [busy, setBusy] = useState(false);
  const own = schedules.filter((schedule) => schedule.serverId === serverId);

  const create = async () => {
    setBusy(true);
    try {
      await api.createSchedule({ serverId, action, time, dayOfWeek: day === "*" ? null : Number(day) });
      toast.success("Tâche planifiée créée");
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Création impossible"));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (schedule: ScheduleData, enabled: boolean) => {
    try {
      await api.updateSchedule(schedule.id, { enabled });
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Mise à jour impossible"));
    }
  };

  const remove = async (schedule: ScheduleData) => {
    try {
      await api.deleteSchedule(schedule.id);
      toast.success("Tâche supprimée");
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error, "Suppression impossible"));
    }
  };

  return (
    <div className="settings-panel">
      <div className="panel-head">
        <div>
          <h2>Tâches planifiées</h2>
          <span>Exécutées par l’agent, à la minute près, dans le fuseau horaire de l’hôte.</span>
        </div>
      </div>

      <div className="schedule-form">
        <label>
          <span>Action</span>
          <NativeSelect value={action} onChange={(event) => setAction(event.target.value as ScheduleAction)} aria-label="Action planifiée">
            {Object.entries(ACTION_LABELS).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <label>
          <span>Heure</span>
          <Input type="time" value={time} onChange={(event) => setTime(event.target.value)} />
        </label>
        <label>
          <span>Fréquence</span>
          <NativeSelect value={day} onChange={(event) => setDay(event.target.value)} aria-label="Fréquence">
            <NativeSelectOption value="*">Tous les jours</NativeSelectOption>
            {DAYS.map((label, index) => (
              <NativeSelectOption key={label} value={String(index)}>
                Chaque {label.toLowerCase()}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <Button className="primary-button" onClick={() => void create()} disabled={disabled || busy}>
          <Plus />
          Planifier
        </Button>
      </div>

      {own.length ? (
        <div className="schedule-list">
          {own.map((schedule) => (
            <div className="schedule-row" key={schedule.id}>
              <Clock3 />
              <div>
                <b>{ACTION_LABELS[schedule.action] ?? schedule.action}</b>
                <small>
                  {schedule.dayOfWeek == null ? "Tous les jours" : `Chaque ${DAYS[schedule.dayOfWeek].toLowerCase()}`} à {schedule.time} · dernière exécution{" "}
                  {schedule.lastRun ? formatDateTime(`${schedule.lastRun}:00`) : "jamais"}
                </small>
                {schedule.lastError ? <em className="schedule-error">Dernière erreur : {schedule.lastError}</em> : null}
              </div>
              <Switch
                checked={schedule.enabled}
                onCheckedChange={(checked) => void toggle(schedule, checked)}
                aria-label={schedule.enabled ? "Désactiver la tâche" : "Activer la tâche"}
                disabled={disabled}
              />
              <button className="schedule-delete" onClick={() => void remove(schedule)} aria-label="Supprimer la tâche" disabled={disabled}>
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={Clock3} title="Aucune tâche planifiée">
          Programmez un backup quotidien ou un redémarrage hebdomadaire pour ce serveur.
        </EmptyState>
      )}
    </div>
  );
}
