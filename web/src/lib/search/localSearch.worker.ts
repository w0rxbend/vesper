import { isScanRequest, scanMessages } from "./localSearch.ts";

self.onmessage = (event: MessageEvent) => {
  const job = isScanRequest(event.data) ? event.data : null;
  if (job === null) return;
  self.postMessage({ requestId: job.requestId, hits: scanMessages(job) });
};
