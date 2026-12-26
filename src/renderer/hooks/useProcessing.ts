import { useState, useCallback, useRef } from "react";
import { toast } from "sonner";
import type { QueuedFile, AppView } from "@/types/tagger";
import type { CommentStrategy } from "@/types/tagger";
import type { SettingsState } from "@/types/tagger";
import { analyzeTrack, writeAnalysisToFile, writeTagsFromAnalysis } from "@/services/taggerService";
import { toUserMessage } from "@/lib/errorMessages";
import { DEFAULT_BATCH_CONCURRENCY, runWithConcurrency } from "../../shared/batchRunner";

interface UseProcessingProps {
  files: QueuedFile[];
  updateFile: (id: string, updates: Partial<QueuedFile>) => void;
  autoSaveJson?: boolean;
  tagStrategy?: SettingsState["tagStrategy"];
  commentStrategy?: CommentStrategy;
}

function tagStrategyToMergeStrategy(s: SettingsState["tagStrategy"]): string {
  const map: Record<SettingsState["tagStrategy"], string> = {
    keep: "keep-existing",
    merge: "combine",
    overwrite: "overwrite",
  };
  return map[s] ?? "keep-existing";
}

export function useProcessing({ files, updateFile, autoSaveJson, tagStrategy, commentStrategy }: UseProcessingProps) {
  const [view, setView] = useState<AppView>("start");
  const [currentIndex, setCurrentIndex] = useState(0);
  const [lastInsight, setLastInsight] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const stoppedRef = useRef(false);

  const pendingFiles = files.filter((f) => f.status === "pending");
  const totalToProcess = files.length;
  const processedSoFar = files.filter(
    (f) => f.status === "completed" || f.status === "error"
  ).length;
  const percentage = totalToProcess > 0 ? Math.round((processedSoFar / totalToProcess) * 100) : 0;

  const estimateTimeRemaining = useCallback(
    (idx: number) => {
      const remaining = Math.max(0, totalToProcess - idx);
      // ~45s analysis per file across concurrent workers
      const avgSeconds = 45;
      const waves = Math.ceil(remaining / DEFAULT_BATCH_CONCURRENCY);
      const totalSeconds = waves * avgSeconds;
      if (totalSeconds < 60) return `~${totalSeconds}s`;
      return `~${Math.ceil(totalSeconds / 60)}m`;
    },
    [totalToProcess]
  );

  const startProcessing = useCallback(async () => {
    if (pendingFiles.length === 0) return;

    setView("processing");
    setIsProcessing(true);
    setCurrentIndex(0);
    setLastInsight(null);
    stoppedRef.current = false;

    const filesToProcess = files.filter((f) => f.status === "pending");
    const mergeStrategy = tagStrategyToMergeStrategy(tagStrategy ?? "overwrite");
    let completedCount = 0;

    await runWithConcurrency(
      filesToProcess,
      DEFAULT_BATCH_CONCURRENCY,
      async (file) => {
        if (stoppedRef.current) return;

        updateFile(file.id, { status: "analyzing" });

        try {
          // ── Step 1: Analyse ──────────────────────────────────────────────────
          const result = await analyzeTrack(file.filePath);

          if (stoppedRef.current) {
            updateFile(file.id, { status: "pending" });
            return;
          }

          // ── Step 2 & 3: Overlap JSON side-car save and ID3 tag write ─────────
          const shouldSaveJson = Boolean(autoSaveJson && window.api);
          const shouldWriteTags = Boolean(tagStrategy !== "keep" && window.api);

          if (shouldWriteTags) {
            updateFile(file.id, { status: "writing-tags", result });
          }

          const postTasks: Array<{ kind: "json" | "tags"; promise: Promise<unknown> }> = [];
          if (shouldSaveJson) {
            postTasks.push({
              kind: "json",
              promise: writeAnalysisToFile(file.filePath, result),
            });
          }
          if (shouldWriteTags) {
            postTasks.push({
              kind: "tags",
              promise: writeTagsFromAnalysis(
                file.filePath,
                result,
                mergeStrategy,
                commentStrategy ?? "tags+summary"
              ),
            });
          }

          if (postTasks.length > 0) {
            const outcomes = await Promise.allSettled(postTasks.map((t) => t.promise));
            outcomes.forEach((outcome, outcomeIdx) => {
              if (outcome.status === "rejected") {
                if (postTasks[outcomeIdx].kind === "json") {
                  toast.error(
                    `Failed to save analysis JSON for ${file.name}: ${toUserMessage(outcome.reason)}`
                  );
                } else {
                  // Tag writing failure is non-fatal – still mark as completed
                  toast.error(
                    `Tags not written for ${file.name}: ${toUserMessage(outcome.reason)}`
                  );
                }
              }
            });
          }

          updateFile(file.id, { status: "completed", result });
          setLastInsight(result.summary ?? null);
          completedCount++;
          setCurrentIndex(Math.min(completedCount, filesToProcess.length - 1));
        } catch (err) {
          if (stoppedRef.current) {
            updateFile(file.id, { status: "pending" });
            return;
          }
          const errorMsg = err instanceof Error ? err.message : "Unknown error";
          updateFile(file.id, {
            status: "error",
            error: errorMsg,
          });
          toast.error(`${file.name}: ${toUserMessage(err)}`);
          completedCount++;
          setCurrentIndex(Math.min(completedCount, filesToProcess.length - 1));
        }
      },
      { shouldStop: () => stoppedRef.current }
    );

    if (stoppedRef.current) {
      setView("start");
      toast.info("Processing stopped.");
    } else {
      setView("results");
    }
    setIsProcessing(false);
  }, [files, pendingFiles, updateFile, autoSaveJson, tagStrategy, commentStrategy]);

  const stopProcessing = useCallback(() => {
    stoppedRef.current = true;
    setIsProcessing(false);
  }, []);

  const resetToStart = useCallback(() => {
    setView("start");
    setCurrentIndex(0);
    setLastInsight(null);
  }, []);

  const currentFileName =
    files.filter((f) => f.status === "pending" || f.status === "analyzing" || f.status === "writing-tags")[0]
      ?.name ?? "";

  return {
    view,
    setView,
    isProcessing,
    currentIndex,
    currentFileName,
    lastInsight,
    percentage,
    totalToProcess,
    processedSoFar,
    estimateTimeRemaining,
    startProcessing,
    stopProcessing,
    resetToStart,
  };
}
