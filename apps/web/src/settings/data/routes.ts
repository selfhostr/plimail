// The downloads of Réglages > Données (`GET …/export`): plain files, not JSON (see download.ts).

/** Plain-file downloads (answered with the file, not JSON). */
export const downloadPaths = {
  mbox: '/api/mail-transfer/export',
  ics: (calendarId: string) => `/api/calendar/calendars/${encodeURIComponent(calendarId)}/export`,
  vcf: (bookId: string) => `/api/address-books/${encodeURIComponent(bookId)}/export`,
  archive: (jobId: string) => `/api/exports/${encodeURIComponent(jobId)}/download`,
};
