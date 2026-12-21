import { ArrowLeft, AlertTriangle, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/composables";

export interface DataErrorPanelProps {
  titleKey: string;
  descriptionKey: string;
  file?: string | null;
  backup?: string | null;
  onRetry?: () => void;
  retryLabelKey?: string;
  onBack?: () => void;
  backLabelKey?: string;
  className?: string;
}

export default function DataErrorPanel({
  titleKey,
  descriptionKey,
  file,
  backup,
  onRetry,
  retryLabelKey = "DataError.retry",
  onBack,
  backLabelKey = "DataError.backLibrary",
  className = "flex h-full items-center justify-center px-6 py-10",
}: DataErrorPanelProps) {
  const { t } = useI18n();

  return (
    <div role="alert" className={className}>
      <div className="border-border/70 bg-muted/30 flex w-full max-w-xl flex-col gap-4 rounded-lg border p-6">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{t(titleKey)}</h2>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              {t(descriptionKey)}
            </p>
          </div>
        </div>

        {file || backup ? (
          <dl className="flex flex-col gap-1.5 text-xs">
            {file ? (
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">{t("DataError.file")}</dt>
                <dd className="font-mono break-all">{file}</dd>
              </div>
            ) : null}
            {backup ? (
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">
                  {t("DataError.backup")}
                </dt>
                <dd className="font-mono break-all">{backup}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {onRetry || onBack ? (
          <div className="flex flex-wrap gap-2">
            {onRetry ? (
              <Button size="sm" onClick={onRetry}>
                <RotateCcw className="icon-sm" />
                {t(retryLabelKey)}
              </Button>
            ) : null}
            {onBack ? (
              <Button size="sm" variant="outline" onClick={onBack}>
                <ArrowLeft className="icon-sm" />
                {t(backLabelKey)}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
