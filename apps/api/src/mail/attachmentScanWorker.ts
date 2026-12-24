// Runs in a worker thread (mail/attachmentScanThread.ts), one attachment per thread: the scan reads files made by
// anyone, so it never runs on the thread that serves everybody.
import { parentPort, workerData } from 'node:worker_threads';
import { scanAttachment } from './attachmentScan.ts';

export type ScanJob = { filename: string; bytes: Uint8Array };

if (parentPort && workerData === 'plimail-attachment-scan') {
  const port = parentPort;
  port.once('message', (job: ScanJob) => port.postMessage(scanAttachment(job.filename, job.bytes)));
}
