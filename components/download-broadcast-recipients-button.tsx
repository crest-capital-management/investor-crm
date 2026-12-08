"use client";

import { useState } from "react";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/toast-provider";
import { downloadBlob } from "@/lib/csv";

/** Downloads everyone the broadcast went to, with each person's send and delivery status, as an Excel file. */
export function DownloadBroadcastRecipientsButton({ broadcastId }: { broadcastId: string }) {
  const { toast } = useToast();
  const [downloading, setDownloading] = useState(false);

  async function handleDownload() {
    setDownloading(true);
    try {
      const response = await fetch(`/api/export/broadcast/${broadcastId}`);
      if (!response.ok) {
        let message = "The download failed. Please try again.";
        try {
          const data = (await response.json()) as { error?: string };
          if (data.error) message = data.error;
        } catch {
          // keep the generic message
        }
        toast(message, "error");
        return;
      }
      const filename =
        response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        "crest-broadcast-recipients.xlsx";
      downloadBlob(await response.blob(), filename);
    } catch {
      toast("The download could not be reached. Check your connection and try again.", "error");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <Button type="button" variant="outline" onClick={handleDownload} disabled={downloading}>
      <Download className="size-4" />
      {downloading ? "Preparing…" : "Download recipients (Excel)"}
    </Button>
  );
}
