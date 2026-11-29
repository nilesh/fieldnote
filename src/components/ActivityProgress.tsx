import { useEffect, useState } from "react";
import { useThemeStore } from "@/stores/themeStore";
import { Progress } from "@/components/ui/progress";

/** A long-running step shown to the user while it runs. */
export interface Activity {
  label: string;
  /** 0 to 100 when the step reports real progress; null when it cannot. */
  percent: number | null;
  /** `Date.now()` when the activity started, for the elapsed-time readout. */
  startedAt: number;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Progress bar for transcription and summarization. Shows a filled bar and a
 * percentage when the step reports progress, and a moving bar when it does
 * not, with the elapsed time in both cases.
 */
export default function ActivityProgress({ activity }: { activity: Activity }) {
  const t = useThemeStore((s) => s.t);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const elapsed = formatElapsed(now - activity.startedAt);
  const determinate = activity.percent !== null;

  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-1.5 text-[12px]">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium" style={{ color: t.tx }}>
          {activity.label}
        </span>
        <span className="tabular-nums" style={{ color: t.tx2 }}>
          {determinate ? `${Math.round(activity.percent!)}% · ${elapsed}` : elapsed}
        </span>
      </div>
      {determinate ? (
        <Progress value={activity.percent} className="h-1.5" aria-label={activity.label} />
      ) : (
        <div
          role="progressbar"
          aria-label={activity.label}
          className="relative h-1.5 w-full overflow-hidden rounded-full"
          style={{ background: t.bgA }}
        >
          <div className="progress-indeterminate h-full rounded-full" style={{ background: t.ac }} />
        </div>
      )}
    </div>
  );
}
