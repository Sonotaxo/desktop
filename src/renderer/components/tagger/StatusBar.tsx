import { useId } from "react";
import { Progress } from "@/components/ui/progress";

interface StatusBarProps {
  status: string;
  percentage: number;
}

export function StatusBar({ status, percentage }: StatusBarProps) {
  const statusId = useId();

  return (
    <div className="flex items-center gap-3 bg-card-header px-4 py-2">
      <span
        id={statusId}
        className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {status}
      </span>
      <Progress
        value={percentage}
        aria-labelledby={statusId}
        className="h-1.5 flex-1"
      />
      <span className="text-[10px] font-mono text-muted-foreground">
        {percentage}%
      </span>
    </div>
  );
}
